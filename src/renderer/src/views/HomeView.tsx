import { useCallback, useEffect, useState } from 'react'
import {
  ArrowRight,
  BookOpenText,
  FilePlus2,
  ImagePlus,
  Link2,
  LoaderCircle,
  Search,
  Sparkles
} from 'lucide-react'
import type {
  DashboardData,
  KnowledgeCard,
  SearchResult,
  Source
} from '../../../shared/types'
import { errorMessage, formatDate, platformLabel } from '../utils'

interface Props {
  onOpenSource: (source: Source | string, quote?: string | null) => void
  onOpenCard: (card: KnowledgeCard | string) => void
  onOpenLibrary: (mode: 'sources' | 'cards') => void
  onReview: () => void
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
}

export function HomeView({ onOpenSource, onOpenCard, onOpenLibrary, onReview, notify }: Props) {
  const [dashboard, setDashboard] = useState<DashboardData | null>(null)
  const [url, setUrl] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [importing, setImporting] = useState(false)
  const [searching, setSearching] = useState(false)

  const load = useCallback(async () => {
    setDashboard(await window.zhiji.dashboard())
  }, [])

  useEffect(() => {
    void load().catch((error) => notify(errorMessage(error), 'error'))
  }, [load, notify])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (!query.trim()) {
        setResults([])
        return
      }
      setSearching(true)
      void window.zhiji
        .search(query)
        .then(setResults)
        .catch((error) => notify(errorMessage(error), 'error'))
        .finally(() => setSearching(false))
    }, 180)
    return () => window.clearTimeout(timer)
  }, [query, notify])

  const importUrl = async (): Promise<void> => {
    if (!url.trim()) return
    setImporting(true)
    try {
      const result = await window.zhiji.createWebSource(url)
      setUrl('')
      notify(result.warning || '链接已加入信息源', result.warning ? 'neutral' : 'success')
      onOpenSource(result.source)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setImporting(false)
    }
  }

  const importFiles = async (): Promise<void> => {
    setImporting(true)
    try {
      const imports = await window.zhiji.importFiles()
      if (imports.length === 0) return
      const warnings = imports.map((item) => item.warning).filter(Boolean)
      notify(warnings[0] || `已导入 ${imports.length} 个信息源`, warnings.length ? 'neutral' : 'success')
      await load()
      onOpenSource(imports[0].source)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="home-view page-scroll">
      <header className="home-header">
        <div>
          <p className="eyebrow">你的学习现场</p>
          <h1>今天想弄懂什么？</h1>
        </div>
        <div className="home-stats" aria-label="知识库统计">
          <span><strong>{dashboard?.stats.sourceCount ?? 0}</strong> 个来源</span>
          <span><strong>{dashboard?.stats.cardCount ?? 0}</strong> 张知识卡</span>
          <span><strong>{dashboard?.stats.learningCount ?? 0}</strong> 次学习</span>
        </div>
      </header>

      <section className="search-stage" aria-label="全局搜索">
        <Search size={21} aria-hidden="true" />
        <input
          data-global-search
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索知识点、文章原文或来源…"
          aria-label="搜索第二大脑"
        />
        {searching ? <LoaderCircle className="spin" size={17} /> : <kbd>⌘ K</kbd>}
      </section>

      {query.trim() && (
        <section className="search-results" aria-label="搜索结果">
          {results.length === 0 && !searching ? (
            <p className="quiet-empty">没有找到相关内容，换个说法试试。</p>
          ) : (
            results.map((result) => (
              <button
                key={`${result.entityType}-${result.id}`}
                className="search-result-row"
                onClick={() =>
                  result.entityType === 'source' ? onOpenSource(result.id) : onOpenCard(result.id)
                }
              >
                <span className={`result-kind ${result.entityType}`}>{result.metadata}</span>
                <span className="result-copy">
                  <strong>{result.title}</strong>
                  <small>{result.excerpt}</small>
                </span>
                <ArrowRight size={16} />
              </button>
            ))
          )}
        </section>
      )}

      {!query.trim() && (
        <>
          <section className="capture-strip" aria-labelledby="capture-title">
            <div className="capture-copy">
              <span className="capture-icon"><Link2 size={18} /></span>
              <div>
                <h2 id="capture-title">放入一个新来源</h2>
                <p>先保存原文，再开始理解。</p>
              </div>
            </div>
            <div className="url-entry">
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void importUrl()
                }}
                placeholder="粘贴微信公众号、小红书分享文字或网页链接"
                aria-label="信息源链接"
              />
              <button className="button primary compact" onClick={() => void importUrl()} disabled={importing || !url.trim()}>
                {importing ? <LoaderCircle className="spin" size={16} /> : <ArrowRight size={16} />}
                打开
              </button>
            </div>
            <button className="button ghost" onClick={() => void importFiles()} disabled={importing}>
              <ImagePlus size={17} /> 图片或 PDF
            </button>
          </section>

          {(dashboard?.dueReviews.length ?? 0) > 0 && (
            <button className="review-callout" onClick={onReview}>
              <span className="review-orbit"><Sparkles size={18} /></span>
              <span>
                <small>今日复习</small>
                <strong>{dashboard?.dueReviews.length} 个知识点正在等你想起来</strong>
              </span>
              <ArrowRight size={18} />
            </button>
          )}

          <div className="home-columns">
            <section className="recent-section">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">继续阅读</p>
                  <h2>最近的信息源</h2>
                </div>
                <button className="text-button" onClick={() => onOpenLibrary('sources')}>查看全部</button>
              </div>
              <div className="source-list">
                {dashboard?.recentSources.length ? (
                  dashboard.recentSources.map((source) => (
                    <button key={source.id} className="source-row" onClick={() => onOpenSource(source)}>
                      <span className={`source-glyph ${source.platform}`}>
                        {source.kind === 'pdf' ? <FilePlus2 size={18} /> : <BookOpenText size={18} />}
                      </span>
                      <span className="source-row-copy">
                        <strong>{source.title}</strong>
                        <small>{platformLabel(source.platform)} · {formatDate(source.createdAt, true)}</small>
                      </span>
                      <span className={`status-dot ${source.status}`} title={source.status} />
                    </button>
                  ))
                ) : (
                  <div className="inline-empty">
                    <BookOpenText size={24} />
                    <p>第一篇文章会出现在这里。</p>
                  </div>
                )}
              </div>
            </section>

            <section className="recent-section memory-section">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">刚刚形成</p>
                  <h2>最近的知识</h2>
                </div>
                <button className="text-button" onClick={() => onOpenLibrary('cards')}>查看全部</button>
              </div>
              <div className="memory-list">
                {dashboard?.recentCards.length ? (
                  dashboard.recentCards.map((card) => (
                    <button key={card.id} className="memory-row" onClick={() => onOpenCard(card.id)}>
                      <span className="memory-index">{String(card.learningCount).padStart(2, '0')}</span>
                      <span className="memory-row-copy">
                        <strong>{card.title}</strong>
                        <small>{card.sourceCount} 个来源 · 学过 {card.learningCount} 次</small>
                      </span>
                      <ArrowRight size={15} />
                    </button>
                  ))
                ) : (
                  <div className="inline-empty">
                    <Sparkles size={24} />
                    <p>从 AI 讲解中保存第一张知识卡。</p>
                  </div>
                )}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  )
}
