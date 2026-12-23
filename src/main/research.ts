import type { EdgeHint, KnowledgeCard, CardVersion } from '../shared/types'
import { knowledgeIdentityKeys } from '../shared/knowledge-identity'

type Concept = { id: string; title: string; aliases: string[] }
type Link = EdgeHint['type']

export function reviewPrompt(card: KnowledgeCard, previous?: { question: string; remembered: boolean }): string {
  const questions: string[] = []
  for (const link of card.relations) {
    const other = '「' + link.title + '」'
    const incoming = link.direction === 'incoming'
    switch (link.relationType) {
      case 'depends_on':
        questions.push(incoming ? other + '的哪一步依赖这个知识点？为什么？' : '如果去掉' + other + '，哪一步会失效？为什么？')
        break
      case 'evolves_from':
        questions.push(incoming ? other + '在它的基础上改进了什么？' : '相比原来的' + other + '，它做了哪些改进？')
        break
      case 'compares':
        questions.push('它和' + other + '最关键的区别是什么？举一个选择其中之一的场景。')
        break
      case 'uses':
        questions.push(incoming ? other + '在什么环节用到它？' : '它在哪一步用到了' + other + '？起什么作用？')
    }
  }
  if (card.sources.length > 1) questions.push('不同来源分别补充了什么？举一个例子，说明结论成立的条件。')
  questions.push('它解决了什么问题？试着用自己的话解释原理。')
  const index = previous ? questions.indexOf(previous.question) : -1
  return index < 0 ? questions[0] : questions[(index + Number(previous?.remembered)) % questions.length]
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[‐‑‒–—]/g, '-')
const latin = (c: string) => /[a-z0-9_]/i.test(c)

function position(text: string, name: string) {
  let at = text.indexOf(name)
  while (at !== -1) {
    const after = text[at + name.length] ?? ''
    if (!(latin(name[0]) && latin(text[at - 1] ?? '')) &&
        !(latin(name.at(-1)!) && latin(after))) return at
    at = text.indexOf(name, at + 1)
  }
  return -1
}

// Only accept direct predicates, not topical co-occurrence or speculation.
function predicate(between: string, before: string, after: string): [Link, boolean] | null {
  const verb = between.trim()
  if (/^(?:依赖于?|需要先掌握|requires|depends on|relies on)$/.test(verb)) return ['depends_on', false]
  if (/^(?:是|is (?:a |the )?prerequisite for)$/.test(verb) && (verb !== '是' || /^(?:的)?前(?:提|置条件|置知识)/.test(after))) return ['depends_on', true]
  if (/^(?:演进自|改进自|扩展自|extends|builds on|evolved from|is derived from)$/.test(verb)) return ['evolves_from', false]
  if (/^在$/.test(verb) && /^的?基础上(?:改进|扩展|演进|发展)/.test(after)) return ['evolves_from', false]
  if (/^(?:使用了?|采用了?|uses|employs)$/.test(verb)) return ['uses', false]
  if (/^(?:相比于?|不同于|区别于|优于|differs from|compared (?:with|to)|versus|vs\.?)$/.test(verb)) return ['compares', false]
  if (/^[与和]$/.test(verb) && (/^(?:的)?(?:区别|差异|对比|不同|相比)/.test(after) || /对比$/.test(before))) return ['compares', false]
  return null
}

export function inferEdges(card: KnowledgeCard, concepts: Concept[], versions: CardVersion[]): EdgeHint[] {
  const passages = versions.slice(0, 20).flatMap(v => v.quote && v.sourceId
    ? [{ text: v.quote, sourceId: v.sourceId, sourceTitle: v.sourceTitle ?? undefined }] : [])
  const hints = new Map<string, EdgeHint>()
  const names = new Map<string, Concept | null>()
  for (const other of [card, ...concepts]) {
    for (const name of [other.title, ...other.aliases].flatMap(knowledgeIdentityKeys)) {
      if (name.length < 2) continue
      names.set(name, names.has(name) && names.get(name)?.id !== other.id ? null : other)
    }
  }
  const samples = [...passages, { text: card.body.slice(0, 12000), sourceId: undefined, sourceTitle: undefined }]
  for (const sample of samples) {
    for (const raw of sample.text.split(/(?<=[。！？!?；;\n])|(?<=\.)\s+/u)) {
      const evidence = raw.trim()
      if (!evidence || evidence.length > 350) continue
      const sentence = normalize(evidence).replace(/\s+/g, ' ')
      if (/不依赖|并非|并不|不是|不需要|无需|未必|可能|是否|假设|不再|没有|不使用|不采用|[?？]|\b(?:not|without|never|may|might|cannot|neither)\b/.test(sentence)) continue
      const matches = [...names].flatMap(([name, concept]) => {
        if (!concept) return []
        const start = position(sentence, name)
        return start < 0 ? [] : [{ concept, start, end: start + name.length }]
      }).sort((a, b) => a.start - b.start || b.end - a.end)
      const terms: typeof matches = []
      for (const m of matches) if (m.start >= (terms.at(-1)?.end ?? 0)) terms.push(m)
      for (let i = 1; i < terms.length; i++) {
        const a = terms[i - 1], b = terms[i]
        if (a.concept.id === b.concept.id || (a.concept.id !== card.id && b.concept.id !== card.id)) continue
        const other = a.concept.id === card.id ? b.concept : a.concept
        if (hints.has(other.id)) continue
        const rule = predicate(sentence.slice(a.end,b.start), sentence.slice(0,a.start).trim(), sentence.slice(b.end).trim())
        if (!rule) continue
        const [type, inverse] = rule
        const edge = card.relations.find(r => r.cardId === other.id)
        if (edge && edge.relationType !== 'related') continue
        const edgeId = edge?.id ?? null
        hints.set(other.id, { from: inverse ? b.concept.id : a.concept.id, to: inverse ? a.concept.id : b.concept.id,
          type, otherTitle: other.title, evidence, sourceId: sample.sourceId, sourceTitle: sample.sourceTitle, edgeId })
        if (hints.size >= 6) return [...hints.values()]
      }
    }
  }
  return [...hints.values()]
}
