import { useCallback, useEffect, useState } from 'react'
import { ArrowRight, Inbox, Link2, LoaderCircle, Trash2 } from 'lucide-react'
import type { InboxItem, Source } from '../../../shared/types'
import { errorMessage, formatDate, platformLabel } from '../utils'

interface Props {
  onOpenSource: (source: Source | string, quote?: string | null) => void
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
  onCountChange: (count: number) => void
}

export function InboxView({ onOpenSource, notify, onCountChange }: Props) {
  const [items, setItems] = useState<InboxItem[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const next = await window.zhiji.listInbox()
    setItems(next)
    onCountChange(next.length)
  }, [onCountChange])

  useEffect(() => {
    void load().catch((error) => notify(errorMessage(error), 'error'))
    return window.zhiji.onInboxChanged(() => void load())
  }, [load, notify])

  const start = async (item: InboxItem): Promise<void> => {
    setBusyId(item.id)
    try {
      const result = await window.zhiji.startInboxItem(item.id)
      await load()
      notify(result.warning || '已移入学习现场', result.warning ? 'neutral' : 'success')
      onOpenSource(result.source)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const dismiss = async (item: InboxItem): Promise<void> => {
    try {
      await window.zhiji.dismissInboxItem(item.id)
      await load()
      notify('已从待学习移除')
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  return (
    <div className="inbox-view page-scroll">
      <header className="page-header inbox-header">
        <div><p className="eyebrow">来自手机微信</p><h1>待学习</h1></div>
        <p>{items.length > 0 ? `${items.length} 条内容，按你的节奏开始` : '新的链接会安静地等在这里'}</p>
      </header>

      {items.length === 0 ? (
        <div className="inbox-empty">
          <span><Inbox size={25} /></span>
          <h2>暂时没有待学习内容</h2>
          <p>把微信公众号、小红书或抖音链接发给 WeiXinClawbot，Mac 开机后会自动出现在这里。</p>
        </div>
      ) : (
        <section className="inbox-list" aria-label="待学习链接">
          {items.map((item) => (
            <article className="inbox-row" key={item.id}>
              <span className={`inbox-platform ${item.platform}`}><Link2 size={17} /></span>
              <div className="inbox-copy">
                <div><strong>{platformLabel(item.platform)}</strong><small>{formatDate(item.receivedAt, true)}</small></div>
                <p>{item.rawText.replace(item.url, '').trim() || item.url}</p>
                <a href={item.url} target="_blank" rel="noreferrer">{item.url}</a>
              </div>
              <div className="inbox-actions">
                <button className="icon-button quiet" title="不再学习" onClick={() => void dismiss(item)} disabled={busyId !== null}>
                  <Trash2 size={16} />
                </button>
                <button className="button primary" onClick={() => void start(item)} disabled={busyId !== null}>
                  {busyId === item.id ? <LoaderCircle className="spin" size={16} /> : <ArrowRight size={16} />}
                  开始学习
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  )
}
