import { useCallback, useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  BookOpenText,
  Download,
  FilePlus2,
  GraduationCap,
  ImagePlus,
  Link2,
  LoaderCircle,
  RotateCcw,
  Search,
  Sparkles
} from 'lucide-react'
import type {
  DashboardData,
  KnowledgeCard,
  PaperSearchResult,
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
  const [paperQuery, setPaperQuery] = useState('')
  const [paperResults, setPaperResults] = useState<PaperSearchResult[]>([])
  const [paperSearching, setPaperSearching] = useState(false)
  const [paperSearchNotice, setPaperSearchNotice] = useState<{
    tone: 'neutral' | 'error'
    message: string
  } | null>(null)
  const [paperImportingId, setPaperImportingId] = useState<string | null>(null)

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

  const importFiles = async (asPaper = false): Promise<void> => {
    setImporting(true)
    try {
      const imports = asPaper ? [await window.zhiji.importLocalPaper()].filter((item) => item !== null) : await window.zhiji.importFiles()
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

  const searchPapers = async (): Promise<void> => {
    if (!paperQuery.trim() || paperSearching) return
    setPaperSearching(true)
    setPaperSearchNotice(null)
    setPaperResults([])
    try {
      const next = await window.zhiji.searchPapers(paperQuery)
      setPaperResults(next)
      if (!next.length) {
        setPaperSearchNotice({ tone: 'neutral', message: '没有找到匹配论文，试试完整标题或作者名。' })
      }
    } catch {
      setPaperSearchNotice({
        tone: 'error',
        message: '暂时无法连接论文索引。可以稍后重试，或直接导入已下载的 PDF。'
      })
    } finally {
      setPaperSearching(false)
    }
  }

  const importPaper = async (paper: PaperSearchResult): Promise<void> => {
    if (paperImportingId) return
    setPaperImportingId(paper.providerId)
    try {
      const result = await window.zhiji.importPaper(paper)
      notify(result.warning || '论文已保存到本地，正在后台生成学术译文和知识候选', result.warning ? 'neutral' : 'success')
      await load()
      onOpenSource(result.source)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setPaperImportingId(null)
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
        {searching ? <LoaderCircle className="spin" size={17} /> : <kbd>{window.zhiji.platform === 'darwin' ? '⌘ K' : 'Ctrl+K'}</kbd>}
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
                placeholder="粘贴微信、小红书、抖音分享文字或网页链接"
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

          <section className="paper-search-panel" aria-labelledby="paper-search-title">
            <div className="paper-search-heading">
              <span className="paper-search-icon"><GraduationCap size={19} /></span>
              <div>
                <h2 id="paper-search-title">搜索并精读论文</h2>
                <p>从 OpenAlex 与 arXiv 查找开放论文，下载后在本地进行双语阅读。</p>
              </div>
              <button type="button" className="button ghost compact" style={{ marginLeft: 'auto' }}
                disabled={importing} onClick={() => void importFiles(true)}>
                {importing ? <LoaderCircle className="spin" size={15} /> : <FilePlus2 size={15} />} 导入论文 PDF
              </button>
            </div>
            <div className="paper-search-entry">
              <Search size={17} />
              <input
                value={paperQuery}
                onChange={(event) => {
                  setPaperQuery(event.target.value)
                  setPaperSearchNotice(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void searchPapers()
                }}
                placeholder="论文标题、作者、关键词，或直接粘贴 arXiv 编号 / 链接"
                aria-label="搜索论文"
                aria-describedby={paperSearchNotice ? 'paper-search-notice' : undefined}
              />
              <button className="button primary compact" onClick={() => void searchPapers()} disabled={paperSearching || !paperQuery.trim()}>
                {paperSearching ? <LoaderCircle className="spin" size={15} /> : <Search size={15} />}
                搜索论文
              </button>
            </div>
            {paperSearchNotice && (
              <div
                id="paper-search-notice"
                className={`paper-search-notice ${paperSearchNotice.tone}`}
                role={paperSearchNotice.tone === 'error' ? 'alert' : 'status'}
              >
                <AlertCircle size={15} aria-hidden="true" />
                <span>{paperSearchNotice.message}</span>
                {paperSearchNotice.tone === 'error' && (
                  <button type="button" onClick={() => void searchPapers()} disabled={paperSearching}>
                    <RotateCcw size={13} aria-hidden="true" />
                    重试
                  </button>
                )}
              </div>
            )}
            {paperResults.length > 0 && (
              <div className="paper-results" aria-label="论文搜索结果">
                {paperResults.map((paper) => (
                  <article key={paper.providerId} className="paper-result">
                    <div className="paper-result-main">
                      <div className="paper-result-meta">
                        <span>{paper.year || '年份未知'}</span>
                        <span>{paper.venue || (paper.provider === 'arxiv' ? 'arXiv' : 'OpenAlex')}</span>
                        <span>{paper.pdfUrl ? '开放 PDF' : '未找到开放 PDF'}</span>
                      </div>
                      <h3>{paper.title}</h3>
                      <p className="paper-authors">{paper.authors.slice(0, 5).join(' · ') || '作者信息未收录'}{paper.authors.length > 5 ? ' 等' : ''}</p>
                      {paper.abstract ? <p className="paper-abstract">{paper.abstract}</p> : null}
                    </div>
                    <button
                      className="button ghost paper-import-button"
                      disabled={!paper.pdfUrl || Boolean(paperImportingId)}
                      onClick={() => void importPaper(paper)}
                    >
                      {paperImportingId === paper.providerId ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}
                      {paperImportingId === paper.providerId ? '下载并解析…' : paper.pdfUrl ? '下载并阅读' : '仅有索引'}
                    </button>
                  </article>
                ))}
              </div>
            )}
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

          {!!dashboard?.studySteps.length && <section className="study-next" aria-label="接下来学什么">
            <h2>接下来学什么</h2>
            {dashboard.studySteps.map(step => <button key={step.cardId} onClick={() => onOpenCard(step.cardId)}>
              <span>{step.kind}</span><strong>{step.title}</strong><small>{step.reason}</small><ArrowRight size={15} />
            </button>)}
          </section>}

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
