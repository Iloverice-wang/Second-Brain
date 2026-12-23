import { recognizeWindows } from './windows-recognition'
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const maximumRecordingBytes = 32 * 1024 * 1024

interface NativeSpeechPayload {
  ok: boolean
  text?: string | null
  code?: string | null
  error?: string | null
}

export const speechErrorMessage = (payload: NativeSpeechPayload): string => {
  if (payload.code === 'speech-denied') {
    return '需要语音识别权限，请在“系统设置 → 隐私与安全性 → 语音识别”中允许知迹语音输入。'
  }
  if (payload.code === 'speech-unavailable') {
    return 'macOS 语音识别当前不可用，请稍后再试。'
  }
  if (payload.code === 'no-speech') {
    return '没有识别到清晰语音，请靠近麦克风再说一次。'
  }
  return payload.error?.trim() || '语音转文字失败，请再试一次。'
}

const recordingBuffer = (audio: Uint8Array | ArrayBuffer): Buffer => {
  if (audio instanceof Uint8Array) {
    return Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength)
  }
  if (audio instanceof ArrayBuffer) return Buffer.from(audio)
  throw new Error('收到的录音格式无效')
}

export class SpeechService {
  private executablePath(): string {
    return app.isPackaged
      ? join(process.resourcesPath, 'native', 'zhiji-speech')
      : join(app.getAppPath(), 'native', 'bin', 'zhiji-speech')
  }

  async transcribe(audio: Uint8Array | ArrayBuffer): Promise<string> {
    const executable = this.executablePath()
    if (process.platform !== 'win32' && !existsSync(executable)) {
      throw new Error('本地语音识别组件尚未构建，请先运行 pnpm native:speech')
    }

    const bytes = recordingBuffer(audio)
    if (bytes.length < 48) throw new Error('录音太短，请说完后再停止。')
    if (bytes.length > maximumRecordingBytes) throw new Error('本次录音太长，请分成几段输入。')
    if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('录音文件格式无效')
    }

    const directory = await mkdtemp(join(tmpdir(), 'zhiji-speech-'))
    const audioPath = join(directory, 'dictation.wav')
    try {
      await writeFile(audioPath, bytes, { mode: 0o600 })
      let stdout = ''
      if (process.platform === 'win32') {
        stdout = await recognizeWindows('speech', audioPath)
      } else try {
        const result = await execFileAsync(executable, [audioPath, 'zh-CN'], {
          encoding: 'utf8',
          maxBuffer: 256 * 1024,
          timeout: 90_000
        })
        stdout = result.stdout
      } catch (error) {
        stdout = typeof error === 'object' && error && 'stdout' in error
          ? String(error.stdout || '')
          : ''
        if (!stdout.trim()) throw error
      }

      let payload: NativeSpeechPayload
      try {
        payload = JSON.parse(stdout.trim()) as NativeSpeechPayload
      } catch {
        throw new Error('语音识别返回了无效结果')
      }
      const text = payload.text?.trim() || ''
      if (!payload.ok || !text) throw new Error(speechErrorMessage(payload))
      return text
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
}
