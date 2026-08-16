import { parseKnowledgeBody } from '../../../shared/knowledge-body'

interface Props {
  body: string
  compact?: boolean
}

export function KnowledgeBodyView({ body, compact = false }: Props) {
  const sections = parseKnowledgeBody(body)
  const mechanism = compact ? sections.mechanism.slice(0, 3) : sections.mechanism
  return (
    <div className={`memory-card-body${compact ? ' compact' : ''}`}>
      <section className="memory-card-gist">
        <span>10 秒抓住</span>
        <p>{sections.gist}</p>
      </section>
      {mechanism.length > 0 && (
        <section className="memory-card-mechanism">
          <div><span>1 分钟理解</span><strong>机制链</strong></div>
          <ol>{mechanism.map((step, index) => <li key={`${index}-${step}`}>{step}</li>)}</ol>
        </section>
      )}
      {sections.boundary && (
        <section className="memory-card-boundary">
          <span>别用错</span>
          <p>{sections.boundary}</p>
        </section>
      )}
    </div>
  )
}
