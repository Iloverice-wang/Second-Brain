import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  ExternalLink,
  FileDown,
  Highlighter,
  Link2,
  LoaderCircle,
  MessageCircleQuestion,
  MoreHorizontal,
  RefreshCw,
  Save,
  Send,
  Sparkles,
  StopCircle,
  X
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type {
  BrowserState,
  ChatEvent,
  ChatMessage,
  KnowledgeCard,
  KnowledgeCardDraft,
  Source,
  SourceDetail
} from '../../../shared/types'
import { errorMessage, formatDate, highlightKnowledgeTerms, platformLabel } from '../utils'

interface Props {
  sourceId: string
  initialQuote: string | null
  onOpenSource: (source: Source | string, quote?: string | null) => void
  onOpenCard: (card: KnowledgeCard | string) => void
  onBack: () => void
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
}

const emptyBrowserState: BrowserState = {
  visible: false,
  url: '',
  canGoBack: false,
  canGoForward: false,
  loading: false
}

const findTextRange = (root: HTMLElement, quote: string): Range | null => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Array<{ node: Text; start: number; end: number }> = []
  let text = ''
  let current = walker.nextNode()
  while (current) {
    const node = current as Text
    const value = node.nodeValue ?? ''
    nodes.push({ node, start: text.length, end: text.length + value.length })
    text += value
    current = walker.nextNode()
  }

  let start = text.indexOf(quote)
  let end = start >= 0 ? start + quote.length : -1
  if (start < 0) {
    const normalizeWithMap = (value: string): { value: string; positions: number[] } => {
      let normalized = ''
      const positions: number[] = []
      let previousWasSpace = false
      for (let index = 0; index < value.length; index += 1) {
        const isSpace = /\s/.test(value[index])
        if (isSpace && previousWasSpace) continue
        normalized += isSpace ? ' ' : value[index]
        positions.push(index)
        previousWasSpace = isSpace
      }
      return { value: normalized, positions }
    }
    const normalizedText = normalizeWithMap(text)
    const normalizedQuote = quote.replace(/\s+/g, ' ').trim()
    const normalizedStart = normalizedText.value.indexOf(normalizedQuote)
    if (normalizedStart >= 0) {
      start = normalizedText.positions[normalizedStart]
      const mappedEnd = normalizedText.positions[normalizedStart + normalizedQuote.length - 1]
      end = (mappedEnd ?? start) + 1
    }
  }
  if (start < 0 || end <= start) return null

  const startEntry = nodes.find((entry) => start >= entry.start && start < entry.end)
  const endEntry = nodes.find((entry) => end > entry.start && end <= entry.end)
  if (!startEntry || !endEntry) return null
  const range = document.createRange()
  range.setStart(startEntry.node, start - startEntry.start)
  range.setEnd(endEntry.node, end - endEntry.start)
  return range
}

export function LearningWorkspace({ sourceId, initialQuote, onOpenCard, onBack, notify }: Props) {
  const [source, setSource] = useState<SourceDetail | null>(null)
  const [viewMode, setViewMode] = useState<'original' | 'reader'>('reader')
  const [browserState, setBrowserState] = useState<BrowserState>(emptyBrowserState)
  const [archiving, setArchiving] = useState(false)
  const [selectedCard, setSelectedCard] = useState<KnowledgeCard | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [question, setQuestion] = useState('')
  const [selectedText, setSelectedText] = useState('')
  const [streamingId, setStreamingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<KnowledgeCardDraft | null>(null)
  const [draftDecision, setDraftDecision] = useState<'create' | 'supplement'>('create')
  const [draftSaving, setDraftSaving] = useState(false)
  const [sessionCards, setSessionCards] = useState<KnowledgeCard[]>([])
  const [completing, setCompleting] = useState(false)
  const [completionOpen, setCompletionOpen] = useState(false)
  const [completionIds, setCompletionIds] = useState<Set<string>>(new Set())
  const browserHostRef = useRef<HTMLDivElement>(null)
  const readerRef = useRef<HTMLDivElement>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)

  const loadSource = useCallback(async () => {
    const detail = await window.zhiji.getSource(sourceId)
    if (!detail) throw new Error('信息源不存在')
    setSource(detail)
    setViewMode(initialQuote && detail.html ? 'reader' : detail.kind === 'web' && detail.url ? 'original' : 'reader')
    setMessages([])
    setDraft(null)
    setSessionCards([])
  }, [initialQuote, sourceId])

  useEffect(() => {
    void loadSource().catch((error) => notify(errorMessage(error), 'error'))
  }, [loadSource, notify])

  useEffect(() => {
    if (!source || viewMode !== 'original' || !source.url) {
      void window.zhiji.hideBrowser()
      return
    }
    void window.zhiji
      .showBrowser(source.id)
      .then(setBrowserState)
      .catch((error) => notify(errorMessage(error), 'error'))
    return () => {
      void window.zhiji.hideBrowser()
    }
  }, [source, viewMode, notify])

  useEffect(() => {
    if (viewMode !== 'original' || !browserHostRef.current) return
    const element = browserHostRef.current
    const update = (): void => {
      const rect = element.getBoundingClientRect()
      void window.zhiji.setBrowserBounds({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height
      })
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [viewMode, source])

  useEffect(() => {
    const unsubscribe = window.zhiji.onChatEvent((event: ChatEvent) => {
      if (!streamingId || event.conversationId !== streamingId) return
      if (event.type === 'chunk' && event.content) {
        setMessages((current) =>
          current.map((message) =>
            message.id === event.conversationId
              ? { ...message, content: `${message.content}${event.content}` }
              : message
          )
        )
      }
      if (event.type === 'done') setStreamingId(null)
      if (event.type === 'error') {
        setStreamingId(null)
        setMessages((current) =>
          current.map((message) =>
            message.id === event.conversationId
              ? { ...message, content: event.message || 'AI 回答失败，请稍后再试。' }
              : message
          )
        )
      }
    })
    return unsubscribe
  }, [streamingId])

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })
  }, [messages])

  const readerHtml = useMemo(() => {
    if (!source) return ''
    return highlightKnowledgeTerms(
      source.html,
      source.relatedCards.map((card) => ({ id: card.id, title: card.title, aliases: card.aliases }))
    )
  }, [source])

  useEffect(() => {
    if (!initialQuote || viewMode !== 'reader' || !readerRef.current || !readerHtml) return
    const frame = window.requestAnimationFrame(() => {
      const root = readerRef.current
      if (!root) return
      const range = findTextRange(root, initialQuote)
      if (!range) {
        notify('已打开来源，但旧摘录在当前离线正文中未能精确定位', 'neutral')
        return
      }
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      range.startContainer.parentElement?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      notify('已跳到这张知识卡对应的原文位置', 'success')
    })
    return () => window.cancelAnimationFrame(frame)
  }, [initialQuote, notify, readerHtml, viewMode])

  const openRelatedCard = async (id: string): Promise<void> => {
    try {
      const card = await window.zhiji.getCard(id)
      setSelectedCard(card)
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const archive = async (): Promise<void> => {
    if (!source) return
    setArchiving(true)
    try {
      const next = await window.zhiji.archiveCurrentSource(source.id)
      setSource(next)
      notify('正文、图片和页面快照已保存到本地', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setArchiving(false)
    }
  }

  const captureSelection = async (): Promise<string> => {
    let text = ''
    if (viewMode === 'original') {
      text = await window.zhiji.browserSelection()
    } else {
      const selection = window.getSelection()
      if (selection && readerRef.current?.contains(selection.anchorNode)) text = selection.toString().trim()
    }
    setSelectedText(text.slice(0, 12000))
    if (!text) notify('先在正文里选中一段文字', 'neutral')
    else notify('已把选中文字带给 AI', 'success')
    return text
  }

  const sendQuestion = async (): Promise<void> => {
    if (!source || !question.trim() || streamingId) return
    const conversationId = crypto.randomUUID()
    const createdAt = new Date().toISOString()
    const userMessage: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: question.trim(),
      createdAt
    }
    const assistantMessage: ChatMessage = {
      id: conversationId,
      role: 'assistant',
      content: '',
      createdAt
    }
    setMessages((current) => [...current, userMessage, assistantMessage])
    setStreamingId(conversationId)
    const request = {
      conversationId,
      sourceId: source.id,
      question: question.trim(),
      selectedText: selectedText || null
    }
    setQuestion('')
    setSelectedText('')
    await window.zhiji.sendChat(request)
  }

  const stopChat = async (): Promise<void> => {
    if (!streamingId) return
    await window.zhiji.cancelChat(streamingId)
    setStreamingId(null)
  }

  const prepareDraft = async (message: ChatMessage, element: HTMLElement): Promise<void> => {
    if (!source) return
    const selection = window.getSelection()
    const selectionInside = selection?.anchorNode ? element.contains(selection.anchorNode) : false
    const text = selectionInside && selection?.toString().trim() ? selection.toString().trim() : message.content
    if (!text) return
    try {
      const next = await window.zhiji.createCardDraft({
        sourceId: source.id,
        selectedText: text,
        question: messages.slice().reverse().find((entry) => entry.role === 'user')?.content
      })
      if (next.suggestedExistingCardId) {
        const existing = await window.zhiji.getCard(next.suggestedExistingCardId)
        if (existing && !next.body.includes(existing.body)) {
          next.body = `${existing.body}\n\n## 新补充\n\n${next.body}`
        }
        setDraftDecision('supplement')
      } else {
        setDraftDecision('create')
      }
      setDraft(next)
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const saveDraft = async (): Promise<void> => {
    if (!draft) return
    setDraftSaving(true)
    try {
      const card = await window.zhiji.saveCardDraft({
        decision: draftDecision,
        cardId: draftDecision === 'supplement' ? draft.suggestedExistingCardId ?? undefined : undefined,
        draft
      })
      setSessionCards((current) => [card, ...current.filter((item) => item.id !== card.id)])
      setDraft(null)
      const refreshed = await window.zhiji.getSource(sourceId)
      if (refreshed) setSource(refreshed)
      notify(draftDecision === 'supplement' ? '知识卡已补充，旧版本仍然保留' : '知识卡已保存', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setDraftSaving(false)
    }
  }

  const showCompletion = (): void => {
    const suggested = new Set([
      ...sessionCards.map((card) => card.id),
      ...(source?.relatedCards.map((card) => card.id) ?? [])
    ])
    setCompletionIds(suggested)
    setCompletionOpen(true)
  }

  const completeLearning = async (): Promise<void> => {
    if (!source) return
    setCompleting(true)
    try {
      await window.zhiji.completeLearning({ sourceId: source.id, cardIds: [...completionIds] })
      setCompletionOpen(false)
      notify(`本次学习完成，记录了 ${completionIds.size} 个知识点`, 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setCompleting(false)
    }
  }

  if (!source) {
    return <div className="center-empty"><LoaderCircle className="spin" size={28} /><p>正在打开学习现场…</p></div>
  }

  return (
    <div className="learning-workspace">
      <aside className="memory-context-pane">
        <div className="context-pane-header">
          <button className="icon-button" onClick={onBack} title="回到首页"><ArrowLeft size={17} /></button>
          <div>
            <small>本篇关联</small>
            <strong>{source.relatedCards.length} 个旧知识</strong>
          </div>
        </div>
        <div className="context-source-meta">
          <span>{platformLabel(source.platform)}</span>
          <p>{source.title}</p>
          <small>{source.wordCount ? `${source.wordCount.toLocaleString()} 字` : '尚未提取正文'} · {formatDate(source.createdAt)}</small>
        </div>
        <div className="related-memory-list">
          {source.relatedCards.map((card, index) => (
            <button key={card.id} onClick={() => void openRelatedCard(card.id)}>
              <span className="relation-node">{index + 1}</span>
              <span>
                <strong>{card.title}</strong>
                <small>学过 {card.learningCount} 次 · {card.sourceCount} 来源</small>
              </span>
            </button>
          ))}
          {source.relatedCards.length === 0 && (
            <div className="context-empty">
              <Link2 size={21} />
              <p>归档正文后，相关旧知识会出现在这里。</p>
            </div>
          )}
        </div>
        <button className="finish-learning-button" onClick={showCompletion}>
          <CheckCircle2 size={17} />
          完成本次学习
        </button>
      </aside>

      <section className="source-stage">
        <header className="source-toolbar">
          <div className="browser-controls">
            <button className="icon-button" disabled={!browserState.canGoBack || viewMode !== 'original'} onClick={() => void window.zhiji.browserBack().then(setBrowserState)}><ChevronLeft size={17} /></button>
            <button className="icon-button" disabled={!browserState.canGoForward || viewMode !== 'original'} onClick={() => void window.zhiji.browserForward().then(setBrowserState)}><ChevronRight size={17} /></button>
            <button className="icon-button" disabled={viewMode !== 'original'} onClick={() => void window.zhiji.browserReload().then(setBrowserState)}><RefreshCw className={browserState.loading ? 'spin' : ''} size={15} /></button>
          </div>
          <div className="source-view-switch">
            {source.kind === 'web' && source.url ? (
              <button className={viewMode === 'original' ? 'is-active' : ''} onClick={() => setViewMode('original')}>原网页</button>
            ) : null}
            <button className={viewMode === 'reader' ? 'is-active' : ''} disabled={!source.html} onClick={() => setViewMode('reader')}>阅读模式</button>
          </div>
          <div className="source-toolbar-actions">
            <button className="button ghost compact" onClick={() => void captureSelection()}><Highlighter size={15} /> 引用选中</button>
            {source.kind === 'web' && (
              <button className="button ghost compact" onClick={() => void archive()} disabled={archiving}>
                {archiving ? <LoaderCircle className="spin" size={15} /> : <FileDown size={15} />}
                {source.status === 'ready' ? '重新归档' : source.platform === 'xiaohongshu' ? '保存图文' : source.platform === 'douyin' ? '保存视频' : '保存离线版'}
              </button>
            )}
          </div>
        </header>

        <div className="source-content-shell">
          {viewMode === 'original' ? (
            <div ref={browserHostRef} className="browser-host">
              <div className="browser-underlay"><ExternalLink size={20} /><p>原网页正在独立安全容器中显示</p></div>
            </div>
          ) : (
            <div
              ref={readerRef}
              className="reader-content page-scroll"
              onClick={(event) => {
                const target = (event.target as HTMLElement).closest<HTMLElement>('[data-card-id]')
                if (target?.dataset.cardId) void openRelatedCard(target.dataset.cardId)
              }}
            >
              <header className="reader-article-header">
                <p>{platformLabel(source.platform)} · {source.author || '作者未记录'}</p>
                <h1>{source.title}</h1>
                {source.excerpt ? <blockquote>{source.excerpt}</blockquote> : null}
              </header>
              {readerHtml ? (
                <div className="reader-article" dangerouslySetInnerHTML={{ __html: readerHtml }} />
              ) : (
                <div className="center-empty reader-empty">
                  <BookOpen size={27} />
                  <h2>还没有可阅读的离线正文</h2>
                  <p>回到原网页，点击“保存离线版”。</p>
                </div>
              )}
            </div>
          )}

          {selectedCard && (
            <aside className="knowledge-popover" aria-label={`${selectedCard.title} 知识卡`}>
              <button className="popover-close" onClick={() => setSelectedCard(null)}><X size={15} /></button>
              <p className="eyebrow">以前学过 {selectedCard.learningCount} 次</p>
              <h2>{selectedCard.title}</h2>
              <p className="knowledge-popover-body">{selectedCard.body.slice(0, 420)}</p>
              <div className="knowledge-popover-footer">
                <span>{selectedCard.sourceCount} 个来源</span>
                <button onClick={() => onOpenCard(selectedCard)}>打开完整知识卡 <ArrowRight size={14} /></button>
              </div>
            </aside>
          )}

          {completionOpen && (
            <aside className="completion-panel">
              <div className="completion-heading">
                <div>
                  <p className="eyebrow">由你确认</p>
                  <h2>这次真正学到了什么？</h2>
                </div>
                <button className="icon-button" onClick={() => setCompletionOpen(false)}><X size={17} /></button>
              </div>
              <p className="completion-note">只有勾选的知识点会增加一次学习记录。</p>
              <div className="completion-list">
                {[...new Map([
                  ...source.relatedCards.map((card) => [card.id, card] as const),
                  ...sessionCards.map((card) => [card.id, card] as const),
                ]).values()].map((card) => {
                  const checked = completionIds.has(card.id)
                  return (
                    <button
                      key={card.id}
                      className={checked ? 'is-checked' : ''}
                      onClick={() => setCompletionIds((current) => {
                        const next = new Set(current)
                        if (next.has(card.id)) next.delete(card.id)
                        else next.add(card.id)
                        return next
                      })}
                    >
                      {checked ? <CheckCircle2 size={18} /> : <Circle size={18} />}
                      <span><strong>{card.title}</strong><small>目前学过 {card.learningCount} 次</small></span>
                    </button>
                  )
                })}
              </div>
              <button className="button primary full" onClick={() => void completeLearning()} disabled={completing}>
                {completing ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />}
                确认完成，记录 {completionIds.size} 个知识点
              </button>
            </aside>
          )}
        </div>
      </section>

      <aside className="ai-pane">
        <header className="ai-pane-header">
          <span className="ai-avatar"><Sparkles size={17} /></span>
          <div><strong>陪读 AI</strong><small>当前文章 + 你的第二大脑</small></div>
          <button className="icon-button quiet"><MoreHorizontal size={17} /></button>
        </header>

        {draft ? (
          <div className="draft-editor page-scroll">
            <div className="draft-editor-header">
              <div><p className="eyebrow">写入前确认</p><h2>{draftDecision === 'supplement' ? '补充已有知识卡' : '新建知识卡'}</h2></div>
              <button className="icon-button" onClick={() => setDraft(null)}><X size={16} /></button>
            </div>
            {draft.suggestedExistingCardTitle && (
              <div className="merge-suggestion">
                <Link2 size={16} />
                <span>可能与“{draft.suggestedExistingCardTitle}”是同一知识点</span>
              </div>
            )}
            <div className="decision-switch">
              <button className={draftDecision === 'create' ? 'is-active' : ''} onClick={() => setDraftDecision('create')}>新建</button>
              <button className={draftDecision === 'supplement' ? 'is-active' : ''} disabled={!draft.suggestedExistingCardId} onClick={() => setDraftDecision('supplement')}>补充已有</button>
            </div>
            <label className="field"><span>知识点名称</span><input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
            <label className="field"><span>别名</span><input value={draft.aliases.join('，')} onChange={(event) => setDraft({ ...draft, aliases: event.target.value.split(/[，,]/).map((item) => item.trim()).filter(Boolean) })} placeholder="英文全称、常见缩写" /></label>
            <label className="field grow"><span>知识正文</span><textarea value={draft.body} onChange={(event) => setDraft({ ...draft, body: event.target.value })} /></label>
            <label className="field"><span>关联知识</span><input value={draft.relationTitles.join('，')} onChange={(event) => setDraft({ ...draft, relationTitles: event.target.value.split(/[，,]/).map((item) => item.trim()).filter(Boolean) })} /></label>
            <div className="draft-source-note"><FileDown size={15} /><span>将保留本篇来源、原文位置和保存时间。</span></div>
            <button className="button primary full" disabled={draftSaving || !draft.title.trim() || !draft.body.trim()} onClick={() => void saveDraft()}>
              {draftSaving ? <LoaderCircle className="spin" size={16} /> : <Save size={16} />}
              确认写入第二大脑
            </button>
          </div>
        ) : (
          <>
            <div className="chat-stream page-scroll">
              {messages.length === 0 && (
                <div className="ai-welcome">
                  <MessageCircleQuestion size={25} />
                  <h2>先按自己的节奏读</h2>
                  <p>遇到不懂的概念直接问我。我会同时查看当前文章和你以前学过的内容。</p>
                  <div className="prompt-starters">
                    <button onClick={() => setQuestion('用直观例子解释这段内容的核心机制')}>用例子解释机制</button>
                    <button onClick={() => setQuestion('它和我以前学过的哪些知识有关？')}>联系以前的知识</button>
                  </div>
                </div>
              )}
              {messages.map((message) => (
                <div key={message.id} className={`chat-message ${message.role}`}>
                  {message.role === 'assistant' ? (
                    <div className="assistant-message-body" data-message-id={message.id}>
                      {message.content ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown> : <span className="typing-dots"><i /><i /><i /></span>}
                      {message.content && message.id !== streamingId ? (
                        <button
                          className="save-explanation"
                          onClick={(event) => void prepareDraft(message, event.currentTarget.parentElement as HTMLElement)}
                        >
                          <Save size={14} /> 选择讲解或整段保存
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <p>{message.content}</p>
                  )}
                </div>
              ))}
              <div ref={chatEndRef} />
            </div>

            <div className="chat-composer">
              {selectedText && (
                <div className="selection-context">
                  <Highlighter size={14} />
                  <span>{selectedText.slice(0, 120)}{selectedText.length > 120 ? '…' : ''}</span>
                  <button onClick={() => setSelectedText('')}><X size={13} /></button>
                </div>
              )}
              <textarea
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault()
                    void sendQuestion()
                  }
                }}
                placeholder="问一个具体问题…"
                rows={3}
              />
              <div className="composer-actions">
                <button className="text-button" onClick={() => void captureSelection()}><Highlighter size={14} /> 引用正文</button>
                {streamingId ? (
                  <button className="send-button stop" onClick={() => void stopChat()}><StopCircle size={17} /></button>
                ) : (
                  <button className="send-button" onClick={() => void sendQuestion()} disabled={!question.trim()}><Send size={17} /></button>
                )}
              </div>
            </div>
          </>
        )}
      </aside>
    </div>
  )
}
