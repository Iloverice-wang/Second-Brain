import { app } from 'electron'
import { accessSync, constants, mkdirSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { Codex } from '@openai/codex-sdk'
import type { CodexModelOption, CodexReasoningEffort, CodexSpeed } from '../shared/types'

export interface AiPromptMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface CodexRunSettings {
  model: string
  reasoningEffort: CodexReasoningEffort
  speed: CodexSpeed
}

export interface CodexTextRunner {
  available?(): boolean
  usingDefault?(model: string): boolean
  run(messages: AiPromptMessage[], settings: CodexRunSettings, signal?: AbortSignal, onModelResolved?: (model: string) => void): Promise<string>
}

const promptFromMessages = (messages: AiPromptMessage[]): string => {
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => message.content)
    .join('\n\n')
  const conversation = messages
    .filter((message) => message.role !== 'system')
    .map((message) => `<turn role="${message.role}">\n${message.content}\n</turn>`)
    .join('\n\n')
  return `你是知迹应用内部的文本生成引擎。严格完成下面的任务，不要读取文件、运行命令、浏览网页、调用工具或修改任何数据。只返回任务要求的最终文本。

<system_instructions>
${system}
</system_instructions>

<conversation>
${conversation}
</conversation>

请接着上面的对话，回答最后一条 user 消息。`
}

export const findCodexExecutable = (
  roots = process.platform === 'win32' ? [] : ['/Applications', join(homedir(), 'Applications')],
  binaries = process.platform === 'win32'
    ? [
        join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe'),
        ...(process.env.PATH || '').split(delimiter).filter(isAbsolute).map(dir => join(dir, 'codex.exe'))
      ]
    : ['/opt/homebrew/bin/codex', '/usr/local/bin/codex']
): string | undefined => [
  ...roots.flatMap((root) => ['ChatGPT.app', 'Codex.app'].flatMap((appName) => {
    const resources = join(root, appName, 'Contents', 'Resources')
    return [join(resources, 'codex-cli/CodexCLI.app/Contents/MacOS/codex'), join(resources, 'codex')]
  })),
  ...binaries
].find((file) => {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
})

// Ask the installed Codex app server for the current account's visible models.
// This RPC does not send a prompt or start an inference task.
export async function listCodexModels(): Promise<CodexModelOption[]> {
  const executable = findCodexExecutable()
  if (!executable) throw new Error('未找到本机 Codex，请先安装并登录')
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    })
    const lines = createInterface({ input: child.stdout })
    const models = new Map<string, CodexModelOption>()
    let finished = false
    const finish = (error?: Error): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      lines.close()
      child.kill()
      if (error) reject(error)
      else resolve([...models.values()])
    }
    const timer = setTimeout(() => finish(new Error('获取 Codex 模型列表超时，请检查网络后刷新')), 15_000)
    const send = (message: object): void => {
      child.stdin.write(JSON.stringify(message) + '\n')
    }
    child.on('error', () => finish(new Error('无法启动本机 Codex')))
    child.on('exit', () => finish(new Error('Codex 模型列表读取中断')))
    child.stdin.on('error', () => finish(new Error('Codex 模型列表读取中断')))
    lines.on('line', (line) => {
      let message: { id?: number; error?: unknown; result?: { data?: unknown[]; nextCursor?: string | null } }
      try { message = JSON.parse(line) } catch { return }
      if (message.id !== 1 && message.id !== 2) return
      if (message.error) return finish(new Error('本机 Codex 无法提供模型列表，请检查登录状态'))
      if (message.id === 1) {
        send({ method: 'initialized', params: {} })
        send({ id: 2, method: 'model/list', params: { limit: 100, includeHidden: false } })
        return
      }
      if (!Array.isArray(message.result?.data)) return finish(new Error('Codex 返回了无效的模型列表'))
      for (const value of message.result.data) {
        if (!value || typeof value !== 'object') continue
        const item = value as { model?: unknown; id?: unknown; displayName?: unknown; isDefault?: unknown; hidden?: unknown }
        const id = typeof item.model === 'string' ? item.model : item.id
        if (typeof id !== 'string' || !id || id === 'auto' || item.hidden === true) continue
        models.set(id, { id, displayName: typeof item.displayName === 'string' ? item.displayName : id, isDefault: item.isDefault === true })
      }
      if (message.result.nextCursor) {
        send({ id: 2, method: 'model/list', params: { limit: 100, includeHidden: false, cursor: message.result.nextCursor } })
      } else {
        finish(models.size ? undefined : new Error('当前 Codex 未返回可用模型'))
      }
    })
    send({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'zhiji', title: 'Zhiji', version: app.getVersion() },
      capabilities: { experimentalApi: false }
    } })
  })
}

export class LocalCodexRunner implements CodexTextRunner {
  private unsupported = new Map<string, number>()

  usingDefault(model: string): boolean {
    return model === 'auto' || (this.unsupported.get(model) ?? 0) > Date.now()
  }
  private readonly workingDirectory: string

  constructor(workingDirectory = join(app.getPath('userData'), 'codex-runtime')) {
    this.workingDirectory = workingDirectory
    mkdirSync(this.workingDirectory, { recursive: true })
  }

  available(): boolean {
    return !app.isPackaged || Boolean(findCodexExecutable())
  }

  async run(
    messages: AiPromptMessage[],
    settings: CodexRunSettings,
    signal?: AbortSignal,
    onModelResolved?: (model: string) => void
  ): Promise<string> {
    const fast = settings.speed === 'fast'
    const installedCodex = findCodexExecutable()
    if (app.isPackaged && !installedCodex) {
      throw new Error('没有找到本机 Codex，请先安装并登录 ChatGPT/Codex，或在设置中切换到 API')
    }
    const codex = new Codex({
      ...(installedCodex ? { codexPathOverride: installedCodex } : {}),
      config: {
        service_tier: fast ? 'fast' : 'default',
        features: { fast_mode: fast }
      }
    })
    let effectiveModel = this.usingDefault(settings.model) ? 'auto' : settings.model
    const request = () => codex.startThread({
      ...(effectiveModel === 'auto' ? {} : { model: effectiveModel }),
      modelReasoningEffort: settings.reasoningEffort,
      sandboxMode: 'read-only',
      workingDirectory: this.workingDirectory,
      skipGitRepoCheck: true,
      approvalPolicy: 'never',
      webSearchMode: 'disabled',
      networkAccessEnabled: false
    }).run(promptFromMessages(messages), { signal })
    const result = await request().catch((error: unknown) => {
      if (signal?.aborted || effectiveModel === 'auto' ||
        !/model is not supported when using Codex with a ChatGPT account/i.test(String(error))) throw error
      // An account's available models can change. Retry the explicit model after
      // a short cooldown, and report a fallback for this individual request.
      this.unsupported.set(settings.model, Date.now() + 5 * 60_000)
      effectiveModel = 'auto'
      return request()
    })
    const text = result.finalResponse.trim()
    if (!text) throw new Error('Codex 没有返回内容')
    onModelResolved?.(effectiveModel)
    return text
  }
}
