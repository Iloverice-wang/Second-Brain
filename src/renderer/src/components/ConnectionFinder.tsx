import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpRight, Link2 } from 'lucide-react'
import { relationNames, type KnowledgeCard, type KnowledgeCardSummary, type KnowledgePathStep } from '../../../shared/types'
import { errorMessage } from '../utils'

export function ConnectionFinder({ card, cards, onOpen }: {
  card: KnowledgeCard
  cards: KnowledgeCardSummary[]
  onOpen: (id: string) => void
}) {
  const [target, setTarget] = useState('')
  const [search, setSearch] = useState('')
  const [path, setPath] = useState<KnowledgePathStep[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let stale = false
    setPath(null)
    setError('')
    if (target) void window.zhiji.connectionPath(card.id, target).then(result => {
      if (!stale) setPath(result)
    }).catch(err => { if (!stale) setError(errorMessage(err)) })
    return () => { stale = true }
  }, [card, target])
  const matches = cards.filter(c => c.id !== card.id &&
    [c.title, ...c.aliases].some(value => value.toLowerCase().includes(search.trim().toLowerCase())))
  return <section className="connection-finder" aria-label="查找关联路径">
    <h3><Link2 size={17} />从「{card.title}」出发</h3>
    <input type="search" aria-label="搜索路径终点" placeholder="输入卡名或别名筛选终点" value={search}
      onChange={event => { setSearch(event.target.value); setTarget('') }} />
    <select value={target} aria-label="路径终点" onChange={event => setTarget(event.target.value)}>
      <option value="">{matches.length ? '选择另一张知识卡' : '没有匹配的卡片'}</option>
      {matches.map(c => <option key={c.id} value={c.id}>{c.title}</option>)}
    </select>
    <p role="status">{error || (!target ? '只沿已确认的关联查找，箭头表示关系方向。' : !path ? '正在查找…' :
      path.length ? '最短路径 · ' + (path.length - 1) + ' 步' : '暂时没有已确认的路径。可以先核对线索或编辑关联。')}</p>
    <ol>{path?.map((step, index) => {
      const via = step.via
      const Arrow = via?.incoming ? ArrowUp : ArrowDown
      return <li key={step.id}>
        {via && <div><Arrow size={14} aria-hidden="true" />
          <span>{via.incoming ? step.title : path[index - 1].title} <b>{relationNames[via.type] || '关联'}</b> {via.incoming ? path[index - 1].title : step.title}
            {via.evidence && <q>{via.evidence}</q>}</span></div>}
        <button onClick={() => onOpen(step.id)} disabled={!index}><span>{String(index+1).padStart(2,'0')}</span>
          {step.title}{index > 0 && <ArrowUpRight size={16} />}</button>
      </li>
    })}</ol>
  </section>
}
