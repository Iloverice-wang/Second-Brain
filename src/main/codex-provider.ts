import { app } from 'electron'
import { accessSync, constants, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Codex } from '@openai/codex-sdk'
import type { CodexReasoningEffort, CodexSpeed } from '../shared/types'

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
  run(messages: AiPromptMessage[], settings: CodexRunSettings, signal?: AbortSignal): Promise<string>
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
  roots = ['/Applications', join(homedir(), 'Applications')],
  binaries = ['/opt/homebrew/bin/codex', '/usr/local/bin/codex']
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

export class LocalCodexRunner implements CodexTextRunner {
  private unsupported = new Set<string>()

  usingDefault(model: string): boolean {
    return model === 'auto' || this.unsupported.has(model)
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
    signal?: AbortSignal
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
    const request = () => codex.startThread({
      ...(this.usingDefault(settings.model) ? {} : { model: settings.model }),
      modelReasoningEffort: settings.reasoningEffort,
      sandboxMode: 'read-only',
      workingDirectory: this.workingDirectory,
      skipGitRepoCheck: true,
      approvalPolicy: 'never',
      webSearchMode: 'disabled',
      networkAccessEnabled: false
    }).run(promptFromMessages(messages), { signal })
    const result = await request().catch((error: unknown) => {
      if (signal?.aborted || settings.model === 'auto' ||
        !/model is not supported when using Codex with a ChatGPT account/i.test(String(error))) throw error
      this.unsupported.add(settings.model)
      return request()
    })
    const text = result.finalResponse.trim()
    if (!text) throw new Error('Codex 没有返回内容')
    return text
  }
}
