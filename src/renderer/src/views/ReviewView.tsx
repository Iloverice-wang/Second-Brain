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

export function ReviewView({ notify, onOpenCard }: Props) {
  const [queue, setQueue] = useState<ReviewItem[]>([])
  const [index, setIndex] = useState(0)
  const [answer, setAnswer] = useState('')
  const [revealed, setRevealed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setQueue(await window.zhiji.getReviewQueue())
      setIndex(0)
    } catch (error) {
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
    if (!current) return
    setSubmitting(true)
    try {
      await window.zhiji.submitReview({
        cardId: current.card.id,
        rating,
        answer,
        question: current.question
      })
      if (index + 1 < queue.length) {
        setIndex(index + 1)
        setAnswer('')
        setRevealed(false)
      } else {
        setIndex(queue.length)
      }
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return <div className="center-empty"><LoaderCircle className="spin" size={28} /><p>正在准备今天的复习…</p></div>

  if (!current) {
    return (
      <div className="review-complete">
        <span><BookOpenCheck size={30} /></span>
        <p className="eyebrow">今日复习</p>
        <h1>{queue.length ? '今天的记忆已经照看好了' : '今天没有到期的知识卡'}</h1>
        <p>不追求连续打卡，只在合适的时间把知识重新想起来。</p>
        <button className="button primary" onClick={() => void load()}>刷新队列</button>
      </div>
    )
  }

  return (
    <div className="review-view page-scroll">
      <header className="page-header review-header">
        <div><p className="eyebrow">主动回忆</p><h1>今日复习</h1></div>
        <div className="review-progress"><span>{index + 1}</span><i /><span>{queue.length}</span></div>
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
          <textarea value={answer} onChange={(event) => setAnswer(event.target.value)} placeholder="不需要完整，写出此刻还能想起的部分…" />
        </label>

        {!revealed ? (
          <button className="button primary reveal-button" onClick={() => setRevealed(true)}><Eye size={17} /> 看知识卡</button>
        ) : (
          <div className="review-answer">
            <div className="review-answer-heading"><Check size={16} /><span>知识卡原文</span></div>
            <KnowledgeBodyView body={current.card.body} />
            <button className="text-button" onClick={() => onOpenCard(current.card)}>查看来源轨迹 <ArrowRight size={14} /></button>
          </div>
        )}
      </article>

      {revealed && (
        <footer className="review-rating">
          <p>对照后，你觉得刚才记得怎么样？</p>
          <div>
            <button disabled={submitting} onClick={() => void rate('forgot')}><Frown size={19} /><span><strong>忘记了</strong><small>明天再见</small></span></button>
            <button disabled={submitting} onClick={() => void rate('fuzzy')}><Meh size={19} /><span><strong>有些模糊</strong><small>稍后巩固</small></span></button>
            <button disabled={submitting} onClick={() => void rate('remembered')}><Smile size={19} /><span><strong>记住了</strong><small>拉长间隔</small></span></button>
          </div>
        </footer>
      )}
    </div>
  )
}
