import { useState } from 'react'
import { ArrowUpRight, Check, GitBranch, History, Layers3 } from 'lucide-react'
import { relationNames, type CardResearch, type EdgeHint, type KnowledgeCard } from '../../../shared/types'
import { formatDate } from '../utils'
import { KnowledgeBodyView } from './KnowledgeBodyView'

type Props = {
  card: KnowledgeCard
  research: CardResearch | null
  onOpenSource: (id: string, quote?: string | null) => void
  onAccept: (hint: EdgeHint) => void
  saving: boolean
}

export function CardNotebook({ card, research, onOpenSource, onAccept, saving }: Props) {
  const [tab, setTab] = useState<'body' | 'sources' | 'history'>('body')
  const versions = research?.versions ?? []
  const hints = research?.hints ?? []
  const labels = { create: '创建知识卡', supplement: '补充笔记', refine: '采用深化稿', legacy: '历史版本' }
  return <>
    <nav className="notebook-tabs" aria-label="知识卡内容">
      <button aria-pressed={tab === 'body'} onClick={() => setTab('body')}>正文</button>
      <button aria-pressed={tab === 'sources'} onClick={() => setTab('sources')}><Layers3 size={14} />来源对照 {card.sourceCount}</button>
      <button aria-pressed={tab === 'history'} onClick={() => setTab('history')}><History size={14} />修订 {card.revisionCount}</button>
    </nav>
    {tab === 'body' ? <KnowledgeBodyView body={card.body} /> : !research ?
      <p className="empty-detail-copy">尚未读取记录</p> : tab === 'sources' ?
      <section className="source-comparison" aria-label="按来源对照">
        {!card.sources.length && <p>还没有可打开的来源。已保存的正文可在修订中查看。</p>}
        {card.sources.map((source, i) => {
          const notes = versions.filter(v => v.sourceId === source.sourceId)
          return <article key={source.sourceId}>
            <header><span>{String(i + 1).padStart(2, '0')}</span>
              <button onClick={() => onOpenSource(source.sourceId, source.quote)}>{source.sourceTitle}<ArrowUpRight size={15} /></button>
            </header>
            {!notes.length && <p className="empty-detail-copy">没有单独保存这份来源的笔记。{source.quote && <q>{source.quote}</q>}</p>}
            {notes.map(v => <div className="source-contribution" key={v.id}>
              <small>{formatDate(v.createdAt, true)} · {labels[v.kind]}</small>
              <KnowledgeBodyView body={v.contribution ?? ''} />
              {v.quote && <details><summary>对照摘录</summary><q>{v.quote}</q>
                <button className="text-button" onClick={() => onOpenSource(source.sourceId, v.quote)}>回到出处 <ArrowUpRight size={14} /></button>
              </details>}
            </div>)}
          </article>
        })}
      </section> :
      <section className="version-list" aria-label="历史全文">
        {versions.map((v,i) => <details key={v.id}>
          <summary>第 {versions.length-i} 版 · {labels[v.kind]}{i === 0 ? '（当前）' : ''}
            <small>{formatDate(v.createdAt, true)} · {v.sourceTitle ?? (v.kind === 'refine' ? '综合整理' : v.kind === 'legacy' ? '未记录出处' : '来源已移除')}</small>
          </summary>
          <KnowledgeBodyView body={v.body} />
        </details>)}
      </section>}
    {hints.length > 0 && <section className="edge-suggestions" aria-label="待核对的关系">
      <h3><GitBranch size={16} /> 关系线索 · {hints.length}</h3>
      {hints.map(hint => <article key={hint.from + ':' + hint.to}>
        <strong>{hint.from === card.id ? card.title : hint.otherTitle} <em>{relationNames[hint.type]}</em> {hint.to === card.id ? card.title : hint.otherTitle}</strong>
        <q>{hint.evidence}</q>
        <div>{hint.sourceId ? <button className="text-button" onClick={() => onOpenSource(hint.sourceId!, hint.evidence)}>{hint.sourceTitle} ↗</button> : <small>依据：当前卡片正文</small>}
          <button className="text-button" disabled={saving} onClick={() => onAccept(hint)}><Check size={14} />{hint.edgeId ? '更新关系' : '确认关联'}</button></div>
      </article>)}
    </section>}
  </>
}
