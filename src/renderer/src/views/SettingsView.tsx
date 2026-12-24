import { useCallback, useEffect, useState } from 'react'
import {
  ALargeSmall,
  ArchiveRestore,
  Brain,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Gauge,
  KeyRound,
  LoaderCircle,
  Minus,
  Plus,
  RotateCcw,
  Save,
  ShieldCheck,
  Upload
} from 'lucide-react'
import { MessageCircleMore, QrCode, Unplug } from 'lucide-react'
import { DEFAULT_CODEX_MODEL, type AiSettings, type CodexModelOption, type WeixinPairing, type WeixinStatus } from '../../../shared/types'
import { errorMessage } from '../utils'
import { isLocalModelUrl } from '../../../shared/local-model'

interface Props {
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
}

const defaultSettings: AiSettings = {
  uiScale: 1,
  provider: 'codex',
  codexModel: DEFAULT_CODEX_MODEL,
  codexReasoningEffort: 'medium',
  codexSpeed: 'standard',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-v4-flash',
  hasApiKey: false,
  reviewDailyTarget: 3,
  relatedKnowledgeLimit: 3
}

export function SettingsView({ notify }: Props) {
  const [settings, setSettings] = useState<AiSettings>(defaultSettings)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [editingApiKey, setEditingApiKey] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | 'export' | 'import' | null>(null)
  const [testMessage, setTestMessage] = useState<string | null>(null)
  const [weixin, setWeixin] = useState<WeixinStatus | null>(null)
  const [pairing, setPairing] = useState<WeixinPairing | null>(null)
  const [weixinBusy, setWeixinBusy] = useState(false)
  const [codexModels, setCodexModels] = useState<CodexModelOption[]>([])
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState<string | null>(null)
  const refreshCodexModels = useCallback(async () => {
    setModelsLoading(true)
    setModelsError(null)
    try {
      setCodexModels(await window.zhiji.listCodexModels())
    } catch (error) {
      setModelsError(errorMessage(error))
    } finally {
      setModelsLoading(false)
    }
  }, [])
  useEffect(() => {
    if (settingsLoaded && settings.provider === 'codex') void refreshCodexModels()
  }, [settingsLoaded, settings.provider, refreshCodexModels])

  useEffect(() => {
    void window.zhiji.getSettings()
      .then((next) => {
        setSettings(next)
        setSettingsLoaded(true)
      })
      .catch((error) => notify(errorMessage(error), 'error'))
    void window.zhiji.getWeixinStatus().then(setWeixin).catch((error) => notify(errorMessage(error), 'error'))
  }, [notify])

  useEffect(() => window.zhiji.onUiScaleChanged((uiScale) => {
    setSettings((current) => ({ ...current, uiScale }))
  }), [])

  useEffect(() => {
    if (!pairing || !['waiting', 'scanned'].includes(pairing.state)) return
    const timer = window.setInterval(() => {
      void Promise.all([window.zhiji.getWeixinPairing(), window.zhiji.getWeixinStatus()]).then(([nextPairing, nextStatus]) => {
        setPairing(nextPairing)
        setWeixin(nextStatus)
        if (nextPairing.state === 'connected') notify('微信投递箱已连接', 'success')
      })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [pairing, notify])

  const pairWeixin = async (): Promise<void> => {
    setWeixinBusy(true)
    try {
      setPairing(await window.zhiji.startWeixinPairing())
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setWeixinBusy(false)
    }
  }

  const disconnectWeixin = async (): Promise<void> => {
    if (!window.confirm('断开后，手机发来的链接不会再进入Second Brain。确定断开吗？')) return
    await window.zhiji.disconnectWeixin()
    setPairing(null)
    setWeixin(await window.zhiji.getWeixinStatus())
    notify('微信投递箱已断开')
  }

  const changeUiScale = async (value: number): Promise<void> => {
    try {
      const uiScale = await window.zhiji.setUiScale(value)
      setSettings((current) => ({ ...current, uiScale }))
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const save = async (): Promise<void> => {
    setBusy('save')
    try {
      const replacingApiKey = settings.provider === 'api' && !isLocalModelUrl(settings.baseUrl) && Boolean(apiKey.trim())
      const next = await window.zhiji.saveSettings({
        provider: settings.provider,
        codexModel: settings.codexModel,
        codexReasoningEffort: settings.codexReasoningEffort,
        codexSpeed: settings.codexSpeed,
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: replacingApiKey ? apiKey : undefined,
        reviewDailyTarget: settings.reviewDailyTarget,
        relatedKnowledgeLimit: settings.relatedKnowledgeLimit
      })
      setSettings(next)
      setApiKey('')
      setEditingApiKey(false)
      notify(
        settings.provider === 'codex'
          ? 'Codex 设置已保存，Second Brain中的 AI 任务将使用这组配置'
          : isLocalModelUrl(settings.baseUrl) ? '本机模型设置已保存'
          : replacingApiKey
            ? '设置已保存，新的 API Key 已由系统加密保存'
            : '设置已保存，继续使用现有 API Key',
        'success'
      )
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const test = async (): Promise<void> => {
    setBusy('test')
    setTestMessage(null)
    try {
      const next = await window.zhiji.saveSettings({
        provider: settings.provider,
        codexModel: settings.codexModel,
        codexReasoningEffort: settings.codexReasoningEffort,
        codexSpeed: settings.codexSpeed,
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: settings.provider === 'api' && apiKey ? apiKey : undefined,
        reviewDailyTarget: settings.reviewDailyTarget,
        relatedKnowledgeLimit: settings.relatedKnowledgeLimit
      })
      setSettings(next)
      if (apiKey && settings.provider === 'api') {
        setApiKey('')
        setEditingApiKey(false)
      }
      const result = await window.zhiji.testAiConnection()
      setTestMessage(result.message)
      notify(result.message, result.ok ? 'success' : 'error')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const exportBackup = async (): Promise<void> => {
    setBusy('export')
    try {
      const result = await window.zhiji.exportBackup()
      if (!result.canceled) notify('完整本地备份已导出', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusy(null)
    }
  }

  const importBackup = async (): Promise<void> => {
    if (!window.confirm('导入会替换当前知识库。系统会先自动导出一份恢复备份，然后重启应用。继续吗？')) return
    setBusy('import')
    try {
      await window.zhiji.importBackup()
    } catch (error) {
      notify(errorMessage(error), 'error')
      setBusy(null)
    }
  }

  return (
    <div className="settings-view page-scroll">
      <header className="page-header"><div><p className="eyebrow">本地优先</p><h1>设置</h1></div></header>

      <section className="settings-section">
        <div className="settings-section-intro">
          <span><ALargeSmall size={19} /></span>
          <div><h2>界面大小</h2><p>同步放大论文、AI 对话、知识库和全部操作文字。</p></div>
        </div>
        <div className="ui-scale-setting">
          <div className="ui-scale-stepper" role="group" aria-label="界面缩放比例">
            <button type="button" onClick={() => void changeUiScale(settings.uiScale - 0.1)} disabled={settings.uiScale <= 0.9} aria-label="缩小界面"><Minus size={16} /></button>
            <output aria-live="polite">{Math.round(settings.uiScale * 100)}%</output>
            <button type="button" onClick={() => void changeUiScale(settings.uiScale + 0.1)} disabled={settings.uiScale >= 1.4} aria-label="放大界面"><Plus size={16} /></button>
          </div>
          <button type="button" className="ui-scale-reset" onClick={() => void changeUiScale(1)} disabled={settings.uiScale === 1}><RotateCcw size={14} />还原</button>
          <small>快捷键：{window.zhiji.platform === 'darwin' ? '⌘+ 放大，⌘− 缩小，⌘0 还原' : 'Ctrl++ 放大，Ctrl+− 缩小，Ctrl+0 还原'}</small>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-intro">
          <span><MessageCircleMore size={19} /></span>
          <div><h2>微信投递箱</h2><p>手机发来的链接先进入“待学习”，不经过 Hermes，也不调用 AI。</p></div>
        </div>
        <div className="weixin-settings">
          {weixin?.configured ? (
            <>
              <div className="connection-line">
                <span className={`connection-dot ${weixin.state}`} />
                <div>
                  <strong>{weixin.state === 'connected' ? '正在接收' : weixin.state === 'error' ? '需要重新绑定' : '等待恢复连接'}</strong>
                  <small>{weixin.accountHint} · {weixin.launchAtLogin ? '已随系统登录启动' : '打开Second Brain后接收'}</small>
                </div>
              </div>
              {weixin.lastError ? <p className="weixin-error">{weixin.lastError}</p> : null}
              <button className="button ghost" onClick={() => void disconnectWeixin()}><Unplug size={16} /> 断开微信</button>
            </>
          ) : pairing?.qrDataUrl ? (
            <div className="pairing-panel">
              <img src={pairing.qrDataUrl} alt="WeiXinClawbot 绑定二维码" />
              <div><strong>{pairing.state === 'scanned' ? '已扫码，请在手机确认' : '用手机微信扫码'}</strong><p>{pairing.message}</p><button className="text-button" onClick={() => { void window.zhiji.cancelWeixinPairing(); setPairing(null) }}>取消</button></div>
            </div>
          ) : (
            <div className="weixin-connect-copy">
              <p>绑定后，微信公众号、小红书和抖音分享链接会自动排进Second Brain。电脑睡眠或关机后，开机将从上次位置继续接收。</p>
              {pairing?.state === 'error' ? <p className="weixin-error">{pairing.message}</p> : null}
              <button className="button primary" onClick={() => void pairWeixin()} disabled={weixinBusy}>
                {weixinBusy ? <LoaderCircle className="spin" size={16} /> : <QrCode size={16} />}
                获取绑定二维码
              </button>
            </div>
          )}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-intro">
          <span><KeyRound size={19} /></span>
          <div><h2>陪读 AI</h2><p>Codex 使用本机 ChatGPT 登录；也可以切回 DeepSeek 等兼容 API。</p></div>
        </div>
        <div className="settings-form">
          <div className="ai-provider-switch" role="tablist" aria-label="AI 接入方式">
            <button type="button" role="tab" aria-selected={settings.provider === 'codex'} className={settings.provider === 'codex' ? 'is-active' : ''} onClick={() => { setSettings({ ...settings, provider: 'codex' }); setTestMessage(null) }}>
              Codex
              <small>ChatGPT 登录</small>
            </button>
            <button type="button" role="tab" aria-selected={settings.provider === 'api'} className={settings.provider === 'api' ? 'is-active' : ''} onClick={() => { setSettings({ ...settings, provider: 'api' }); setTestMessage(null) }}>
              API
              <small>DeepSeek / 兼容接口</small>
            </button>
          </div>

          {settings.provider === 'codex' ? (
            <div className="codex-settings">
              <div className="codex-account-row">
                <div><strong>使用本机 Codex</strong><small>沿用 ChatGPT 登录，需要联网。账号不支持所选模型时跟随本机默认模型。</small></div>
                <span>联网推理</span>
              </div>
              <div className="codex-model-field">
                <label className="field">
                  <span>模型</span>
                  <select value={settings.codexModel} onChange={(event) => setSettings({ ...settings, codexModel: event.target.value })}>
                    <option value="auto">跟随本机默认模型{codexModels.find(model => model.isDefault) ? `（${codexModels.find(model => model.isDefault)?.displayName}）` : ''}</option>
                    {codexModels.map(model => <option key={model.id} value={model.id}>{model.displayName}</option>)}
                    {settings.codexModel !== 'auto' && !codexModels.some(model => model.id === settings.codexModel) &&
                      <option value={settings.codexModel}>{settings.codexModel === DEFAULT_CODEX_MODEL ? 'GPT-6.2 Sol' : settings.codexModel}{modelsLoading ? '' : '（当前设置）'}</option>}
                  </select>
                </label>
                <button type="button" className="text-button" onClick={() => void refreshCodexModels()} disabled={modelsLoading}>
                  {modelsLoading ? <LoaderCircle size={14} className="spin" /> : <RotateCcw size={14} />} {modelsLoading ? '正在同步' : '刷新模型'}
                </button>
                {modelsError && <small className="codex-model-error" role="status">{modelsError}</small>}
              </div>
              <label className="field">
                <span>推理强度</span>
                <select value={settings.codexReasoningEffort} onChange={(event) => setSettings({ ...settings, codexReasoningEffort: event.target.value as AiSettings['codexReasoningEffort'] })}>
                  <option value="low">低</option>
                  <option value="medium">中等</option>
                  <option value="high">高</option>
                  <option value="xhigh">超高</option>
                </select>
              </label>
              <div className="codex-speed-setting">
                <div><span><Gauge size={15} />速度</span><small>Fast 响应更快，也会消耗更多 Codex credits。</small></div>
                <div className="speed-switch" role="radiogroup" aria-label="Codex 速度">
                  <button type="button" role="radio" aria-checked={settings.codexSpeed === 'standard'} className={settings.codexSpeed === 'standard' ? 'is-active' : ''} onClick={() => setSettings({ ...settings, codexSpeed: 'standard' })}>标准</button>
                  <button type="button" role="radio" aria-checked={settings.codexSpeed === 'fast'} className={settings.codexSpeed === 'fast' ? 'is-active' : ''} onClick={() => setSettings({ ...settings, codexSpeed: 'fast' })}>Fast</button>
                </div>
              </div>
            </div>
          ) : (
            <div className="api-settings">
              <label className="field"><span>接口地址</span><input value={settings.baseUrl} onChange={(event) => setSettings({ ...settings, baseUrl: event.target.value })} /></label>
              <label className="field"><span>模型名称</span><input value={settings.model} onChange={(event) => setSettings({ ...settings, model: event.target.value })} placeholder="deepseek-v4-flash" /></label>
              {isLocalModelUrl(settings.baseUrl) ? (
                <p>本机兼容服务。请先启动模型，填写服务提供的模型名。不会使用云端 API Key。</p>
              ) : !settingsLoaded ? (
                <div className="api-key-saved"><span>正在读取 API Key 状态…</span></div>
              ) : settings.hasApiKey && !editingApiKey ? (
                <div className="api-key-saved">
                  <div><span>API Key <em>已保存</em></span><strong>••••••••••••••••</strong><small>由系统加密保存在本机，切换到 Codex 也不会删除。</small></div>
                  <button type="button" className="button ghost" onClick={() => setEditingApiKey(true)}>更换 API Key</button>
                </div>
              ) : (
                <label className="field"><span>API Key {settings.hasApiKey ? <em>输入新 Key</em> : null}</span><input type="password" name="zhiji-api-key-replacement" autoComplete="new-password" data-1p-ignore="true" data-lpignore="true" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="输入 API Key" />{settings.hasApiKey ? <button type="button" className="api-key-cancel" onClick={() => { setApiKey(''); setEditingApiKey(false) }}>取消更换，沿用现有 Key</button> : null}</label>
              )}
            </div>
          )}
          <div className="settings-actions">
            <button className="button ghost" onClick={() => void test()} disabled={busy !== null}>{busy === 'test' ? <LoaderCircle className="spin" size={16} /> : <ShieldCheck size={16} />} 测试连接</button>
            <button className="button primary" onClick={() => void save()} disabled={busy !== null}>{busy === 'save' ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />} 保存设置</button>
          </div>
          {testMessage ? <p className="settings-feedback"><CheckCircle2 size={15} /> {testMessage}</p> : null}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-intro">
          <span><Brain size={19} /></span>
          <div><h2>关联知识</h2><p>阅读一篇新文章时，左侧只露出最相关的少量旧知识。</p></div>
        </div>
        <div className="settings-inline-control">
          <label htmlFor="related-limit">每篇最多显示</label>
          <input id="related-limit" type="number" min={1} max={12} value={settings.relatedKnowledgeLimit} onChange={(event) => setSettings({ ...settings, relatedKnowledgeLimit: Number(event.target.value) })} />
          <span>条</span>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-intro">
          <span><ArchiveRestore size={19} /></span>
          <div><h2>主动复习</h2><p>每天只安排少量卡片，不制造打卡压力。</p></div>
        </div>
        <div className="settings-inline-control">
          <label htmlFor="review-target">每日复习数量</label>
          <input id="review-target" type="number" min={1} max={30} value={settings.reviewDailyTarget} onChange={(event) => setSettings({ ...settings, reviewDailyTarget: Number(event.target.value) })} />
          <span>条</span>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-section-intro">
          <span><Database size={19} /></span>
          <div><h2>本地数据</h2><p>文章、图片、知识卡和学习历史都留在这台 Mac。</p></div>
        </div>
        <div className="data-actions">
          <button onClick={() => void exportBackup()} disabled={busy !== null}><Download size={17} /><span><strong>导出完整备份</strong><small>不包含 API Key 和网站登录 Cookie</small></span></button>
          <button onClick={() => void importBackup()} disabled={busy !== null}><Upload size={17} /><span><strong>从备份恢复</strong><small>恢复前自动保留当前数据</small></span></button>
          <button onClick={() => void window.zhiji.revealDataFolder()}><ExternalLink size={17} /><span><strong>打开数据文件夹</strong><small>查看本地归档与数据库位置</small></span></button>
        </div>
      </section>
    </div>
  )
}
