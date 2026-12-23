import { useCallback, useEffect, useState } from 'react'
import {
  ArrowRight,
  BookOpenCheck,
  Brain,
  Check,
  Eye,
  Frown,
  LoaderCircle,
  Meh,
  Smile
} from 'lucide-react'
import type { KnowledgeCard, ReviewItem, ReviewRating } from '../../../shared/types'
import { errorMessage, formatDate } from '../utils'
import { KnowledgeBodyView } from '../components/KnowledgeBodyView'

interface Props {
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
  onOpenCard: (card: KnowledgeCard | string) => void
}

const ratings = { forgot: '忘记了', fuzzy: '有些模糊', remembered: '记住了' }

export function ReviewView({ notify, onOpenCard }: Props) {
  const [queue, setQueue] = useState<ReviewItem[]>([])
  const [index, setIndex] = useState(0)
  const [answer, setAnswer] = useState('')
  const [revealed, setRevealed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [failed, setFailed] = useState(false)
  const [results, setResults] = useState<{ id: string; title: string; rating: ReviewRating; dueAt: string }[]>([])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setQueue(await window.zhiji.getReviewQueue())
      setFailed(false)
      setResults([])
      setIndex(0)
      setAnswer('')
      setRevealed(false)
    } catch (error) {
      setFailed(true)
      notify(errorMessage(error), 'error')
    } finally {
      setLoading(false)
    }
  }, [notify])

  useEffect(() => {
    void load()
  }, [load])

  const current = queue[index]

  const rate = async (rating: ReviewRating): Promise<void> => {
    if (!current || submitting || !revealed) return
    setSubmitting(true)
    try {
      const saved = await window.zhiji.submitReview({
        cardId: current.card.id,
        dueAt: current.dueAt,
        rating,
        answer,
        question: current.question
      })
      if (!saved) throw new Error('评分未保存，请重试')
      setResults((rows) => [...rows, { id: saved.card.id, title: saved.card.title, rating, dueAt: saved.dueAt }])
      setIndex(index + 1)
      setAnswer('')
      setRevealed(false)
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return <div className="center-empty"><LoaderCircle className="spin" size={28} /><p>正在准备今天的复习…</p></div>

  if (failed) return <div className="center-empty"><p>未能读取复习队列</p><button className="button" onClick={() => void load()}>重新加载</button></div>

  if (!current) {
    return (
      <div className="review-complete">
        <span><BookOpenCheck size={30} /></span>
        <p className="eyebrow">今日复习</p>
        <h1>{queue.length ? '本轮复习完成' : '今天暂无待复习的知识卡'}</h1>
        <p>{queue.length ? `本轮已复习 ${queue.length} 张，下一次复习已按记忆程度安排。` : '今日额度已用完，或还没有需要复习的知识卡。'}</p>
        {results.length > 0 && (
          <div className="review-receipt" aria-label="复习记录">
            {results.map((result) => (
              <button key={result.id} onClick={() => onOpenCard(result.id)}>
                <strong>{result.title}</strong><span>{ratings[result.rating]}</span>
                <span>{formatDate(result.dueAt)} 再复习</span><ArrowRight size={15} />
              </button>
            ))}
          </div>
        )}
        <button className="button primary" onClick={() => void load()}>刷新队列</button>
      </div>
    )
  }

  return (
    <div className="review-view page-scroll" key={current.card.id}>
      <header className="page-header review-header">
        <div><p className="eyebrow">主动回忆</p><h1>今日复习</h1></div>
        <div className="review-progress"><span>{index + 1}</span><progress value={index + 1} max={queue.length} aria-label="当前题号" /><span>{queue.length}</span></div>
      </header>

      <article className="review-stage">
        <div className="review-question-meta">
          <span><Brain size={15} /> 学过 {current.card.learningCount} 次</span>
          <span>{current.card.sourceCount} 个来源</span>
          <span>到期于 {formatDate(current.dueAt)}</span>
        </div>
        <p className="review-card-title">{current.card.title}</p>
        <h2>{current.question}</h2>
        <label className="recall-field">
          <span>先写下你能想起的内容</span>
          <textarea value={answer} readOnly={revealed} onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                setRevealed(true)
              }
            }} placeholder={revealed ? '本次未填写' : `先凭记忆回答，按 ${window.zhiji.platform === 'darwin' ? '⌘ Enter' : 'Ctrl+Enter'} 对照知识卡…`} />
        </label>

        {!revealed ? (
          <button className="button primary reveal-button" onClick={() => setRevealed(true)}><Eye size={17} /> 看知识卡</button>
        ) : (
          <div className="review-answer">
            <div className="review-answer-heading"><Check size={16} /><span>知识卡原文</span></div>
            <KnowledgeBodyView body={current.card.body} />
            {current.previous && (
              <details className="review-history">
                <summary>上次作答 · {formatDate(current.previous.reviewedAt)} · {ratings[current.previous.rating]}</summary>
                <strong>{current.previous.question}</strong>
                <p>{current.previous.answer || '上次未填写答案'}</p>
              </details>
            )}
            <button className="text-button" onClick={() => onOpenCard(current.card)}>查看来源轨迹 <ArrowRight size={14} /></button>
          </div>
        )}
      </article>

      {revealed && (
        <footer className="review-rating">
          <p>对照后，你觉得刚才记得怎么样？</p>
          <div>
            {(['forgot', 'fuzzy', 'remembered'] as const).map((rating) => {
              const Icon = { forgot: Frown, fuzzy: Meh, remembered: Smile }[rating]
              const days = current.intervals[rating]
              return <button key={rating} disabled={submitting} onClick={() => void rate(rating)}>
                <Icon size={19} /><span><strong>{ratings[rating]}</strong><small>{days === 1 ? '明天' : `${days} 天后`}</small></span>
              </button>
            })}
          </div>
        </footer>
      )}
    </div>
  )
}
