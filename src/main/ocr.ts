import { recognizeWindows } from './windows-recognition'
import { app } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

interface OcrPayload {
  text: string
  lines: Array<{
    text: string
    confidence: number
    x: number
    y: number
    width: number
    height: number
  }>
}

export class OcrService {
  private executablePath(): string {
    return app.isPackaged
      ? join(process.resourcesPath, 'native', 'zhiji-ocr')
      : join(app.getAppPath(), 'native', 'bin', 'zhiji-ocr')
  }

  available(): boolean {
    return process.platform === 'win32' || existsSync(this.executablePath())
  }

  async recognize(imagePath: string): Promise<OcrPayload> {
    if (process.platform === 'win32') return JSON.parse(await recognizeWindows('ocr', imagePath))
    const executable = this.executablePath()
    if (!existsSync(executable)) {
      throw new Error('本地 OCR 组件尚未构建，请先运行 pnpm native:ocr')
    }
    const { stdout } = await execFileAsync(executable, [imagePath], {
      maxBuffer: 20 * 1024 * 1024,
      timeout: 120_000
    })
    const result = JSON.parse(stdout) as OcrPayload
    if (!result || typeof result.text !== 'string') throw new Error('OCR 返回了无效结果')
    return result
  }
}
