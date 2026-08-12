import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  Clock3,
  FileText,
  Library,
  Search,
  Trash2
} from 'lucide-react'
import type { KnowledgeCard, KnowledgeCardSummary, Source } from '../../../shared/types'
import { errorMessage, formatDate, platformLabel } from '../utils'

interface Props {
  initialMode: 'sources' | 'cards'
  activeCardId: string | null
  onModeChange: (mode: 'sources' | 'cards') => void
  onOpenSource: (source: Source | string, quote?: string | null) => void
  onOpenCard: (id: string | null) => void
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
}

export function LibraryView({
  initialMode,
  activeCardId,
  onModeChange,
  onOpenSource,
  onOpenCard,
  notify
}: Props) {
  const [mode, setMode] = useState(initialMode)
  const [sources, setSources] = useState<Source[]>([])
  const [cards, setCards] = useState<KnowledgeCardSummary[]>([])
  const [cardDetail, setCardDetail] = useState<KnowledgeCard | null>(null)
  const [query, setQuery] = useState('')

  const load = useCallback(async () => {
    const [nextSources, nextCards] = await Promise.all([
      window.zhiji.listSources(),
      window.zhiji.listCards()
    ])
    setSources(nextSources)
    setCards(nextCards)
  }, [])

  useEffect(() => {
    void load().catch((error) => notify(errorMessage(error), 'error'))
  }, [load, notify])

  useEffect(() => {
    setMode(initialMode)
  }, [initialMode])

  useEffect(() => {
    if (!activeCardId) {
      setCardDetail(null)
      return
    }
    void window.zhiji
      .getCard(activeCardId)
      .then(setCardDetail)
      .catch((error) => notify(errorMessage(error), 'error'))
  }, [activeCardId, notify])

  const normalized = query.trim().toLocaleLowerCase()
  const visibleSources = useMemo(
    () =>
      normalized
        ? sources.filter((source) => `${source.title} ${source.excerpt ?? ''}`.toLocaleLowerCase().includes(normalized))
        : sources,
    [normalized, sources]
  )
  const visibleCards = useMemo(
    () =>
      normalized
        ? cards.filter((card) => `${card.title} ${card.aliases.join(' ')} ${card.summary}`.toLocaleLowerCase().includes(normalized))
        : cards,
    [cards, normalized]
  )

  const switchMode = (next: 'sources' | 'cards'): void => {
    setMode(next)
    onModeChange(next)
    if (next === 'sources') onOpenCard(null)
  }

  const removeSource = async (source: Source): Promise<void> => {
    if (!window.confirm(`确定删除“${source.title}”及其本地归档吗？关联知识卡不会被删除。`)) return
    try {
      await window.zhiji.removeSource(source.id)
      await load()
      notify('信息源及其本地文件已删除', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  return (
    <div className="library-view">
      <header className="page-header library-header">
        <div>
          <p className="eyebrow">可追溯的长期记忆</p>
          <h1>知识库</h1>
        </div>
        <div className="segmented-control" aria-label="知识库类型">
          <button className={mode === 'sources' ? 'is-active' : ''} onClick={() => switchMode('sources')}>
            信息源 <span>{sources.length}</span>
          </button>
          <button className={mode === 'cards' ? 'is-active' : ''} onClick={() => switchMode('cards')}>
            知识卡 <span>{cards.length}</span>
          </button>
        </div>
        <label className="small-search">
          <Search size={16} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="筛选当前列表" />
        </label>
      </header>

      <div className={cardDetail && mode === 'cards' ? 'library-body with-detail' : 'library-body'}>
        <div className="library-list page-scroll">
          {mode === 'sources' &&
            visibleSources.map((source) => (
              <article className="library-source-row" key={source.id}>
                <button className="row-main" onClick={() => onOpenSource(source)}>
                  <span className="document-icon"><FileText size={18} /></span>
                  <span>
                    <strong>{source.title}</strong>
                    <small>{platformLabel(source.platform)} · {formatDate(source.createdAt, true)} · {source.wordCount.toLocaleString()} 字</small>
                    {source.excerpt ? <p>{source.excerpt}</p> : null}
                  </span>
                </button>
                <div className="row-actions">
                  <span className={`source-state ${source.status}`}>{source.status === 'ready' ? '已归档' : source.status === 'failed' ? '需处理' : '待归档'}</span>
                  <button className="icon-button quiet" title="删除来源" onClick={() => void removeSource(source)}>
                    <Trash2 size={16} />
                  </button>
                </div>
              </article>
            ))}

          {mode === 'cards' &&
            visibleCards.map((card) => (
              <button
                className={activeCardId === card.id ? 'library-card-row is-active' : 'library-card-row'}
                key={card.id}
                onClick={() => onOpenCard(card.id)}
              >
                <span className="card-title-line">
                  <strong>{card.title}</strong>
                  <span>{card.sourceCount} 来源</span>
                </span>
                <p>{card.summary}</p>
                <span className="card-meta-line">
                  <span><Clock3 size={13} /> 学过 {card.learningCount} 次</span>
                  <span>更新于 {formatDate(card.updatedAt)}</span>
                </span>
              </button>
            ))}

          {(mode === 'sources' ? visibleSources : visibleCards).length === 0 && (
            <div className="center-empty compact-empty">
              <Library size={26} />
              <h2>{query ? '没有匹配内容' : mode === 'sources' ? '还没有信息源' : '还没有知识卡'}</h2>
              <p>{query ? '清空筛选词再看看。' : '完成一次陪读后，记忆会在这里留下。'}</p>
            </div>
          )}
        </div>

        {cardDetail && mode === 'cards' && (
          <aside className="card-detail page-scroll">
            <div className="card-detail-kicker">
              <span>知识卡</span>
              <small>第 {cardDetail.revisionCount} 版</small>
            </div>
            <h2>{cardDetail.title}</h2>
            {cardDetail.aliases.length > 0 && (
              <div className="alias-line">{cardDetail.aliases.map((alias) => <span key={alias}>{alias}</span>)}</div>
            )}
            <div className="card-detail-stats">
              <span><strong>{cardDetail.learningCount}</strong> 学习次数</span>
              <span><strong>{cardDetail.sourceCount}</strong> 知识来源</span>
            </div>
            <div className="knowledge-body preserve-lines">{cardDetail.body}</div>

            {cardDetail.relations.length > 0 && (
              <section className="detail-section">
                <h3>相关知识</h3>
                <div className="relation-chips">
                  {cardDetail.relations.map((relation) => (
                    <button key={relation.id} onClick={() => onOpenCard(relation.cardId)}>{relation.title}</button>
                  ))}
                </div>
              </section>
            )}

            <section className="detail-section provenance-section">
              <h3>来源轨迹</h3>
              {cardDetail.sources.map((source, index) => (
                <button key={source.sourceId} onClick={() => onOpenSource(source.sourceId, source.quote)}>
                  <span className="source-sequence">{String(index + 1).padStart(2, '0')}</span>
                  <span>
                    <strong>{source.sourceTitle}</strong>
                    <small>{platformLabel(source.platform)} · {formatDate(source.lastLearnedAt)}</small>
                    {source.quote ? <q>{source.quote.slice(0, 110)}</q> : null}
                  </span>
                  <ArrowUpRight size={15} />
                </button>
              ))}
            </section>
          </aside>
        )}
      </div>
    </div>
  )
}
