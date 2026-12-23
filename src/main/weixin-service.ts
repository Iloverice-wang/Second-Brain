import { app, safeStorage } from 'electron'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import QRCode from 'qrcode'
import type {
  WeixinConnectionState,
  WeixinPairing,
  WeixinStatus
} from '../shared/types'
import { ZhijiDatabase } from './database'
import { platformFromUrl } from './source-service'

const ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com'
const CHANNEL_VERSION = '2.2.0'
const ILINK_CLIENT_VERSION = (2 << 16) | (2 << 8)
const GET_UPDATES = 'ilink/bot/getupdates'
const SEND_MESSAGE = 'ilink/bot/sendmessage'
const GET_QR = 'ilink/bot/get_bot_qrcode'
const GET_QR_STATUS = 'ilink/bot/get_qrcode_status'

interface Credentials {
  accountId: string
  token: string
  baseUrl: string
  ownerId: string
}

interface ReceiverState {
  syncBuffer: string
  ownerId: string
  lastReceivedAt: string | null
}

interface ILinkMessage {
  message_id?: string | number
  from_user_id?: string
  context_token?: string
  create_time_ms?: string | number
  item_list?: Array<{
    type?: number
    text_item?: { text?: string }
  }>
}

const emptyPairing = (): WeixinPairing => ({ state: 'idle', qrDataUrl: null, message: null })

const sleep = (milliseconds: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(resolve, milliseconds)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true }
    )
  })

const randomWeixinUin = (): string =>
  Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64')

const extractText = (message: ILinkMessage): string =>
  message.item_list
    ?.filter((item) => item.type === 1 && item.text_item?.text)
    .map((item) => item.text_item?.text ?? '')
    .join('\n')
    .trim() ?? ''

export const extractSharedUrls = (text: string): string[] => {
  const matches = text.match(/https?:\/\/[^\s，。！？、<>"']+/gi) ?? []
  const urls: string[] = []
  for (const match of matches) {
    const candidate = match.replace(/[)）\]】}〉》]+$/, '')
    try {
      const url = new URL(candidate)
      if (!['http:', 'https:'].includes(url.protocol)) continue
      url.hash = ''
      const normalized = url.href
      if (!urls.includes(normalized)) urls.push(normalized)
    } catch {
      // Ignore malformed fragments in a WeChat share message.
    }
  }
  return urls.slice(0, 8)
}

class WeixinCredentialStore {
  private readonly credentialPath: string
  private readonly statePath: string

  constructor(directory = app.getPath('userData')) {
    this.credentialPath = join(directory, 'weixin-credentials.json')
    this.statePath = join(directory, 'weixin-receiver.json')
  }

  has(): boolean {
    return existsSync(this.credentialPath)
  }

  get(): Credentials | null {
    if (!existsSync(this.credentialPath) || !safeStorage.isEncryptionAvailable()) return null
    try {
      const payload = JSON.parse(readFileSync(this.credentialPath, 'utf8')) as { encrypted?: string }
      if (!payload.encrypted) return null
      return JSON.parse(
        safeStorage.decryptString(Buffer.from(payload.encrypted, 'base64'))
      ) as Credentials
    } catch {
      return null
    }
  }

  set(credentials: Credentials): void {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密服务当前不可用')
    const encrypted = safeStorage.encryptString(JSON.stringify(credentials))
    writeFileSync(
      this.credentialPath,
      JSON.stringify({ encrypted: encrypted.toString('base64') }),
      { encoding: 'utf8', mode: 0o600 }
    )
  }

  clear(): void {
    rmSync(this.credentialPath, { force: true })
    rmSync(this.statePath, { force: true })
  }

  getState(): ReceiverState {
    try {
      const value = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<ReceiverState>
      return {
        syncBuffer: typeof value.syncBuffer === 'string' ? value.syncBuffer : '',
        ownerId: typeof value.ownerId === 'string' ? value.ownerId : '',
        lastReceivedAt: typeof value.lastReceivedAt === 'string' ? value.lastReceivedAt : null
      }
    } catch {
      return { syncBuffer: '', ownerId: '', lastReceivedAt: null }
    }
  }

  setState(state: ReceiverState): void {
    writeFileSync(this.statePath, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 })
  }
}

export class WeixinInboxService {
  private readonly store: WeixinCredentialStore
  private receiverController: AbortController | null = null
  private pairingController: AbortController | null = null
  private connectionState: WeixinConnectionState = 'disconnected'
  private pairing: WeixinPairing = emptyPairing()
  private lastError: string | null = null

  constructor(
    private database: ZhijiDatabase,
    private onInboxChanged: (count: number) => void,
    storageDirectory?: string
  ) {
    this.store = new WeixinCredentialStore(storageDirectory)
  }

  start(): void {
    if (!this.store.has() || this.receiverController) return
    const credentials = this.store.get()
    if (!credentials) {
      this.connectionState = 'error'
      this.lastError = '微信凭据无法解密，请重新绑定'
      return
    }
    this.receiverController = new AbortController()
    void this.receiveLoop(credentials, this.receiverController.signal)
  }

  stop(): void {
    this.receiverController?.abort()
    this.receiverController = null
    this.pairingController?.abort()
    this.pairingController = null
    this.connectionState = 'disconnected'
  }

  status(): WeixinStatus {
    const credentials = this.store.get()
    const receiverState = this.store.getState()
    return {
      configured: Boolean(credentials),
      state: this.connectionState,
      accountHint: credentials?.accountId
        ? `${credentials.accountId.slice(0, 6)}…${credentials.accountId.slice(-6)}`
        : null,
      lastReceivedAt: receiverState.lastReceivedAt,
      lastError: this.lastError,
      launchAtLogin: app.getLoginItemSettings(this.loginItemOptions()).openAtLogin
    }
  }

  pairingStatus(): WeixinPairing {
    return this.pairing
  }

  async startPairing(): Promise<WeixinPairing> {
    this.cancelPairing()
    this.pairingController = new AbortController()
    const signal = this.pairingController.signal
    this.pairing = { state: 'waiting', qrDataUrl: null, message: '正在获取二维码…' }
    void this.pair(signal)
    return this.pairing
  }

  cancelPairing(): void {
    this.pairingController?.abort()
    this.pairingController = null
    if (this.pairing.state !== 'connected') this.pairing = emptyPairing()
  }

  disconnect(): void {
    this.stop()
    this.store.clear()
    this.pairing = emptyPairing()
    this.lastError = null
    if (process.platform !== 'win32' || app.isPackaged)
      app.setLoginItemSettings({ ...this.loginItemOptions(), openAtLogin: false })
  }

  private loginItemOptions(): { path?: string; args?: string[] } {
    return process.platform === 'win32'
      ? { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--background'] }
      : {}
  }

  private async pair(signal: AbortSignal): Promise<void> {
    try {
      const response = await this.getJson(
        `${ILINK_BASE_URL}/${GET_QR}?bot_type=3`,
        signal,
        40_000
      )
      let qrcode = String(response.qrcode ?? '')
      const scanData = String(response.qrcode_img_content ?? qrcode)
      if (!qrcode || !scanData) throw new Error('微信没有返回可用的二维码')
      this.pairing = {
        state: 'waiting',
        qrDataUrl: await QRCode.toDataURL(scanData, {
          width: 288,
          margin: 2,
          color: { dark: '#254d3c', light: '#fbfaf6' }
        }),
        message: '请用手机微信扫码，并在手机上确认'
      }

      let statusBaseUrl = ILINK_BASE_URL
      const deadline = Date.now() + 8 * 60_000
      while (!signal.aborted && Date.now() < deadline) {
        const status = await this.getJson(
          `${statusBaseUrl}/${GET_QR_STATUS}?qrcode=${encodeURIComponent(qrcode)}`,
          signal,
          40_000
        )
        const state = String(status.status ?? 'wait')
        if (state === 'scaned') {
          this.pairing = { ...this.pairing, state: 'scanned', message: '已扫码，请在手机微信中确认' }
        } else if (state === 'scaned_but_redirect') {
          const redirectHost = String(status.redirect_host ?? '')
          if (redirectHost) statusBaseUrl = `https://${redirectHost}`
        } else if (state === 'confirmed') {
          const credentials: Credentials = {
            accountId: String(status.ilink_bot_id ?? ''),
            token: String(status.bot_token ?? ''),
            baseUrl: String(status.baseurl ?? statusBaseUrl ?? ILINK_BASE_URL).replace(/\/+$/, ''),
            ownerId: String(status.ilink_user_id ?? '')
          }
          if (!credentials.accountId || !credentials.token) throw new Error('微信返回的绑定凭据不完整')
          this.store.set(credentials)
          this.store.setState({ syncBuffer: '', ownerId: credentials.ownerId, lastReceivedAt: null })
          if (process.platform !== 'win32' || app.isPackaged) {
            app.setLoginItemSettings({ ...this.loginItemOptions(), openAtLogin: true })
          }
          this.pairing = { state: 'connected', qrDataUrl: null, message: '微信投递箱已连接' }
          this.pairingController = null
          this.start()
          return
        } else if (state === 'expired') {
          throw new Error('二维码已过期，请重新获取')
        }
        await sleep(900, signal)
      }
      if (!signal.aborted) throw new Error('二维码已过期，请重新获取')
    } catch (error) {
      if (signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      this.pairing = { state: 'error', qrDataUrl: null, message }
      this.lastError = message
      this.pairingController = null
    }
  }

  private async receiveLoop(credentials: Credentials, signal: AbortSignal): Promise<void> {
    let receiverState = this.store.getState()
    let failures = 0
    this.connectionState = 'connecting'
    this.lastError = null
    while (!signal.aborted) {
      try {
        const response = await this.postJson(
          credentials.baseUrl,
          GET_UPDATES,
          { get_updates_buf: receiverState.syncBuffer },
          credentials.token,
          signal,
          42_000
        )
        const ret = Number(response.ret ?? 0)
        const errcode = Number(response.errcode ?? 0)
        if (ret !== 0 || errcode !== 0) {
          if (ret === -14 || errcode === -14) throw new Error('微信连接已过期，请在知迹设置中重新绑定')
          throw new Error(String(response.errmsg ?? `微信接收错误 ${ret || errcode}`))
        }
        this.connectionState = 'connected'
        failures = 0
        for (const raw of Array.isArray(response.msgs) ? response.msgs : []) {
          const message = raw as ILinkMessage
          const senderId = String(message.from_user_id ?? '')
          if (!senderId || senderId === credentials.accountId) continue
          const allowedOwner = receiverState.ownerId || credentials.ownerId
          if (allowedOwner && allowedOwner !== senderId) continue
          if (!receiverState.ownerId) receiverState.ownerId = senderId
          const delivery = this.receiveMessage(message)
          if (delivery.added > 0) {
            receiverState.lastReceivedAt = new Date().toISOString()
            await this.reply(credentials, message, `已加入知迹待学习：${delivery.added} 条`, signal)
          } else if (delivery.total > 0) {
            await this.reply(credentials, message, '这条链接已经在知迹里了', signal)
          }
        }
        const nextBuffer = String(response.get_updates_buf ?? '')
        if (nextBuffer) receiverState.syncBuffer = nextBuffer
        this.store.setState(receiverState)
      } catch (error) {
        if (signal.aborted) break
        failures += 1
        const message = error instanceof Error ? error.message : String(error)
        this.lastError = message
        this.connectionState = /过期|重新绑定/.test(message) ? 'error' : 'paused'
        await sleep(Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5)), signal).catch(() => undefined)
      }
    }
    if (this.receiverController?.signal === signal) this.receiverController = null
    if (this.connectionState !== 'error') this.connectionState = 'disconnected'
  }

  private receiveMessage(message: ILinkMessage): { added: number; total: number } {
    const text = extractText(message)
    const urls = extractSharedUrls(text)
    let added = 0
    const timestamp = Number(message.create_time_ms)
    const receivedAt = Number.isFinite(timestamp) && timestamp > 0
      ? new Date(timestamp).toISOString()
      : new Date().toISOString()
    urls.forEach((url, index) => {
      const result = this.database.addInboxItem({
        messageId: message.message_id ? `${message.message_id}:${index}` : null,
        url,
        platform: platformFromUrl(url),
        rawText: text,
        receivedAt
      })
      if (result.inserted) added += 1
    })
    if (added > 0) this.onInboxChanged(this.database.countInbox())
    return { added, total: urls.length }
  }

  private async reply(
    credentials: Credentials,
    message: ILinkMessage,
    text: string,
    signal: AbortSignal
  ): Promise<void> {
    const to = String(message.from_user_id ?? '')
    if (!to || !message.context_token) return
    try {
      await this.postJson(
        credentials.baseUrl,
        SEND_MESSAGE,
        {
          msg: {
            from_user_id: '',
            to_user_id: to,
            client_id: randomUUID(),
            message_type: 2,
            message_state: 2,
            context_token: message.context_token,
            item_list: [{ type: 1, text_item: { text } }]
          }
        },
        credentials.token,
        signal,
        15_000
      )
    } catch {
      // A failed acknowledgement must not discard a successfully saved inbox item.
    }
  }

  private async getJson(url: string, signal: AbortSignal, timeout: number): Promise<Record<string, unknown>> {
    const controller = new AbortController()
    const abort = (): void => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          'iLink-App-Id': 'bot',
          'iLink-App-ClientVersion': String(ILINK_CLIENT_VERSION)
        }
      })
      if (!response.ok) throw new Error(`微信服务返回 HTTP ${response.status}`)
      return (await response.json()) as Record<string, unknown>
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }

  private async postJson(
    baseUrl: string,
    endpoint: string,
    payload: Record<string, unknown>,
    token: string,
    signal: AbortSignal,
    timeout: number
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController()
    const abort = (): void => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const body = JSON.stringify({ ...payload, base_info: { channel_version: CHANNEL_VERSION } })
      const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/${endpoint}`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'content-type': 'application/json',
          AuthorizationType: 'ilink_bot_token',
          Authorization: `Bearer ${token}`,
          'X-WECHAT-UIN': randomWeixinUin(),
          'iLink-App-Id': 'bot',
          'iLink-App-ClientVersion': String(ILINK_CLIENT_VERSION)
        },
        body
      })
      if (!response.ok) throw new Error(`微信服务返回 HTTP ${response.status}`)
      return (await response.json()) as Record<string, unknown>
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
  }
}
