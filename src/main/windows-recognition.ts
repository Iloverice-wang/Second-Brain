import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

const ocr = String.raw`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
} | Select-Object -First 1
function Wait-Operation($operation, $type) {
  $asTask.MakeGenericMethod($type).Invoke($null, @($operation)).GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (!$engine) { throw '请在 Windows 语言选项中安装文字识别组件' }
$file = Wait-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:ZHIJI_INPUT)) ([Windows.Storage.StorageFile])
$stream = Wait-Operation ($file.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
$decoder = Wait-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$limit = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
if ([Math]::Max($decoder.PixelWidth, $decoder.PixelHeight) -gt $limit) {
  $scale = $limit / [Math]::Max($decoder.PixelWidth, $decoder.PixelHeight)
  $transform = [Windows.Graphics.Imaging.BitmapTransform,Windows.Graphics.Imaging,ContentType=WindowsRuntime]::new()
  $transform.ScaledWidth = [uint32][Math]::Max(1,[Math]::Floor($decoder.PixelWidth*$scale))
  $transform.ScaledHeight = [uint32][Math]::Max(1,[Math]::Floor($decoder.PixelHeight*$scale))
  $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync(
    [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
    [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore,
    $transform,
    [Windows.Graphics.Imaging.ExifOrientationMode]::IgnoreExifOrientation,
    [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage
  )) ([Windows.Graphics.Imaging.SoftwareBitmap])
} else {
  $bitmap = Wait-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
}
$result = Wait-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = @(foreach ($line in $result.Lines) {
  $boxes = $line.Words.BoundingRect
  $left = ($boxes.X | Measure-Object -Minimum).Minimum
  $top = ($boxes.Y | Measure-Object -Minimum).Minimum
  $right = ($boxes | ForEach-Object { $_.X + $_.Width } | Measure-Object -Maximum).Maximum
  $bottom = ($boxes | ForEach-Object { $_.Y + $_.Height } | Measure-Object -Maximum).Maximum
  # Match Vision's normalized bottom-left origin. Windows supplies no confidence
  # score, so mark returned lines as eligible for the downstream OCR filter.
  @{ text=($line.Text -replace '(?<=\p{IsCJKUnifiedIdeographs})\s+(?=\p{IsCJKUnifiedIdeographs})',''); confidence=1; x=$left/$bitmap.PixelWidth; y=1-$bottom/$bitmap.PixelHeight
     width=($right-$left)/$bitmap.PixelWidth; height=($bottom-$top)/$bitmap.PixelHeight }
})
@{ text=($lines.text -join [Environment]::NewLine); lines=$lines }
`

const speech = String.raw`
Add-Type -AssemblyName System.Speech
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new([Globalization.CultureInfo]::GetCultureInfo('zh-CN'))
$engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
$engine.SetInputToWaveFile($env:ZHIJI_INPUT)
$parts = @(while ($true) {
  try { $phrase = $engine.Recognize() }
  catch {
    if ($_.Exception.InnerException -is [InvalidOperationException] -and
        $engine.AudioState -eq [System.Speech.Recognition.AudioState]::Stopped) { break }
    throw
  }
  if (!$phrase) { break }
  $phrase.Text
})
@{ ok=($parts.Count -gt 0); text=($parts -join ''); code=$(if (!$parts.Count) { 'no-speech' }) }
`

export async function recognizeWindows(kind: 'ocr' | 'speech', path: string): Promise<string> {
  // Keep user-controlled filenames out of the PowerShell program.
  const script = `
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $ErrorActionPreference = 'Stop'
    try {
      & { ${kind === 'ocr' ? ocr : speech} } | ConvertTo-Json -Depth 5 -Compress
    } catch {
      @{ error=$_.Exception.Message } | ConvertTo-Json -Compress
    }`
  const { stdout } = await run(powershell, [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')
  ], {
    env: { ...process.env, ZHIJI_INPUT: path },
    windowsHide: true, timeout: 120_000, maxBuffer: 20 * 1024 * 1024
  })
  const result = JSON.parse(stdout)
  if (result.error) {
    const hint = kind === 'ocr' ? '请检查图片及 Windows 语言包' : '请检查 Windows 中文语音识别组件'
    throw new Error(`${hint}（${result.error}）`)
  }
  return stdout
}
