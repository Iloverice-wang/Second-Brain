import { useEffect, useState } from 'react'
import {
  ArchiveRestore,
  Brain,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  KeyRound,
  LoaderCircle,
  Save,
  ShieldCheck,
  Upload
} from 'lucide-react'
import { MessageCircleMore, QrCode, Unplug } from 'lucide-react'
import type { AiSettings, WeixinPairing, WeixinStatus } from '../../../shared/types'
import { errorMessage } from '../utils'

interface Props {
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
}

const defaultSettings: AiSettings = {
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

  useEffect(() => {
    void window.zhiji.getSettings()
      .then((next) => {
        setSettings(next)
        setSettingsLoaded(true)
      })
      .catch((error) => notify(errorMessage(error), 'error'))
    void window.zhiji.getWeixinStatus().then(setWeixin).catch((error) => notify(errorMessage(error), 'error'))
  }, [notify])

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
    if (!window.confirm('断开后，手机发来的链接不会再进入知迹。确定断开吗？')) return
    await window.zhiji.disconnectWeixin()
    setPairing(null)
    setWeixin(await window.zhiji.getWeixinStatus())
    notify('微信投递箱已断开')
  }

  const save = async (): Promise<void> => {
    setBusy('save')
    try {
      const replacingApiKey = Boolean(apiKey.trim())
      const next = await window.zhiji.saveSettings({
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: replacingApiKey ? apiKey : undefined,
        reviewDailyTarget: settings.reviewDailyTarget,
        relatedKnowledgeLimit: settings.relatedKnowledgeLimit
      })
      setSettings(next)
      setApiKey('')
      setEditingApiKey(false)
      notify(replacingApiKey ? '设置已保存，新的 API Key 已进入 macOS 钥匙串' : '设置已保存，继续使用现有 API Key', 'success')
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
      if (apiKey) {
        const next = await window.zhiji.saveSettings({
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey,
          reviewDailyTarget: settings.reviewDailyTarget,
          relatedKnowledgeLimit: settings.relatedKnowledgeLimit
        })
        setSettings(next)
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
                  <small>{weixin.accountHint} · {weixin.launchAtLogin ? '已随 Mac 登录启动' : '打开知迹后接收'}</small>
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
              <p>绑定后，微信公众号、小红书和抖音分享链接会自动排进知迹。Mac 睡眠或关机后，开机将从上次位置继续接收。</p>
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
          <div><h2>陪读 AI</h2><p>支持 DeepSeek V4 和其他 OpenAI 兼容接口。</p></div>
        </div>
        <div className="settings-form">
          <label className="field"><span>接口地址</span><input value={settings.baseUrl} onChange={(event) => setSettings({ ...settings, baseUrl: event.target.value })} /></label>
          <label className="field"><span>模型名称</span><input value={settings.model} onChange={(event) => setSettings({ ...settings, model: event.target.value })} placeholder="deepseek-v4-flash" /></label>
          {!settingsLoaded ? (
            <div className="api-key-saved"><span>正在读取 API Key 状态…</span></div>
          ) : settings.hasApiKey && !editingApiKey ? (
            <div className="api-key-saved">
              <div><span>API Key <em>已保存</em></span><strong>••••••••••••••••</strong><small>保存在 macOS 钥匙串中，保存其他设置时不会重复写入。</small></div>
              <button type="button" className="button ghost" onClick={() => setEditingApiKey(true)}>更换 API Key</button>
            </div>
          ) : (
            <label className="field"><span>API Key {settings.hasApiKey ? <em>输入新 Key</em> : null}</span><input type="password" name="zhiji-api-key-replacement" autoComplete="new-password" data-1p-ignore="true" data-lpignore="true" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="输入 API Key" />{settings.hasApiKey ? <button type="button" className="api-key-cancel" onClick={() => { setApiKey(''); setEditingApiKey(false) }}>取消更换，沿用现有 Key</button> : null}</label>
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
