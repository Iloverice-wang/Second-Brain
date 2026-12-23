import { type CSSProperties, useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronRight,
  CircleDot,
  Compass,
  FileText,
  GitBranch,
  Image as ImageIcon,
  Layers3,
  Library,
  Link2,
  LoaderCircle,
  Map as MapIcon,
  Maximize2,
  MessageCircle,
  Minimize2,
  PencilLine,
  Play,
  Save,
  Search,
  Sparkles,
  Trash2,
  X
} from 'lucide-react'
import { KNOWLEDGE_TAXONOMY, knowledgeDomainForPath } from '../../../shared/knowledge-taxonomy'
import type { CardRelation, KnowledgeCard, KnowledgeCardRefinement, KnowledgeCardSummary, Source } from '../../../shared/types'
import { KnowledgeBodyView } from '../components/KnowledgeBodyView'
import { CardNotebook } from '../components/CardNotebook'
import { ConnectionFinder } from '../components/ConnectionFinder'
import type { CardResearch, EdgeHint } from '../../../shared/types'
import { relationNames, type RelationEdit } from '../../../shared/types'
import { errorMessage, formatDate, platformLabel } from '../utils'

interface Props {
  initialMode: 'sources' | 'cards'
  activeCardId: string | null
  onModeChange: (mode: 'sources' | 'cards') => void
  onOpenSource: (source: Source | string, quote?: string | null) => void
  onOpenCard: (id: string | null) => void
  notify: (message: string, tone?: 'neutral' | 'success' | 'error') => void
}

type SourceCategory = 'paper' | 'wechat' | 'xiaohongshu' | 'douyin' | 'other'

const sourceCategories = [
  { id: 'paper', label: '学术论文', icon: BookOpen },
  { id: 'xiaohongshu', label: '小红书', icon: ImageIcon },
  { id: 'douyin', label: '抖音', icon: Play },
  { id: 'wechat', label: '微信公众号', icon: MessageCircle },
  { id: 'other', label: '其他', icon: FileText }
] as const

const domainIcons = [Layers3, Compass, GitBranch, CircleDot]

const sourceCategoryFor = (source: Source): SourceCategory => {
  if (['paper', 'wechat', 'xiaohongshu', 'douyin'].includes(source.platform)) {
    return source.platform as SourceCategory
  }
  const location = `${source.url ?? ''} ${source.originalPath ?? ''}`.toLocaleLowerCase()
  if (location.includes('xhslink.cn') || location.includes('xiaohongshu.com')) return 'xiaohongshu'
  if (location.includes('mp.weixin.qq.com')) return 'wechat'
  if (location.includes('douyin.com')) return 'douyin'
  if (source.kind === 'pdf' || location.includes('arxiv.org')) return 'paper'
  return 'other'
}

const relationLabel = (relation: CardRelation): string => {
  const labels: Record<string, string> = relationNames
  const label = labels[relation.relationType] ?? '有关联'
  if (relation.direction === 'outgoing') return label
  const incomingLabels: Record<string, string> = {
    depends_on: '被依赖',
    evolves_from: '演进为',
    uses: '被使用',
    solves: '被解决',
    part_of: '包含'
  }
  return incomingLabels[relation.relationType] ?? label
}

const relationTone = (relationType: string): string => {
  if (['depends_on', 'part_of', 'evolves_from'].includes(relationType)) return 'structure'
  if (['uses', 'solves'].includes(relationType)) return 'action'
  if (relationType === 'compares') return 'contrast'
  return 'related'
}

const relationPositionsFor = (count: number): Array<{ x: number; y: number }> => {
  if (count <= 0) return []
  if (count === 1) return [{ x: 84, y: 50 }]
  if (count === 2) return [{ x: 16, y: 50 }, { x: 84, y: 50 }]
  if (count === 3) return [{ x: 50, y: 13 }, { x: 84, y: 73 }, { x: 16, y: 73 }]

  const radiusX = count >= 9 ? 40 : count >= 6 ? 38 : 36
  const radiusY = count >= 9 ? 38 : count >= 6 ? 36 : 34
  const startAngle = count === 4 ? -Math.PI * 0.75 : -Math.PI / 2
  return Array.from({ length: Math.min(count, 12) }, (_, index) => {
    const angle = startAngle + (Math.PI * 2 * index) / count
    const nodeRadiusX = count >= 9 && index % 2 === 1 ? 33 : radiusX
    const nodeRadiusY = count >= 9 && index % 2 === 1 ? 31 : radiusY
    return {
      x: Number((50 + Math.cos(angle) * nodeRadiusX).toFixed(2)),
      y: Number((50 + Math.sin(angle) * nodeRadiusY).toFixed(2))
    }
  })
}

const relationCurve = (position: { x: number; y: number }): string => {
  const bendX = position.x < 50 ? 37 : 63
  return `M 50 50 C ${bendX} 50, ${bendX} ${position.y}, ${position.x} ${position.y}`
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
  const [research, setResearch] = useState<CardResearch | null>(null)
  const [filter, setFilter] = useState('')
  const [finding, setFinding] = useState(false)
  const [mapPage, setMapPage] = useState(0)
  const [highlight, setHighlight] = useState('')
  useEffect(() => {
    let stale = false
    setResearch(null)
    setFinding(false)
    setFilter('')
    setMapPage(0)
    setHighlight('')
    if (cardDetail && cardDetail.id === activeCardId) {
      void window.zhiji.cardResearch(cardDetail.id).then(value => {
        if (!stale) setResearch(value)
      }).catch(error => { if (!stale) notify(errorMessage(error), 'error') })
    }
    return () => { stale = true }
  }, [cardDetail, activeCardId, notify])
  const [query, setQuery] = useState('')
  const [sourceCategory, setSourceCategory] = useState<SourceCategory | null>(null)
  const [selectedDomain, setSelectedDomain] = useState<string | null>(null)
  const [mapFocused, setMapFocused] = useState(false)
  const [cardFocused, setCardFocused] = useState(false)
  const [readingSize, setReadingSize] = useState(() => {
    const size = Number(localStorage.getItem('zhiji.cardReadingSize'))
    return [16, 18, 20, 22, 24].includes(size) ? size : 18
  })
  useEffect(() => {
    localStorage.setItem('zhiji.cardReadingSize', String(readingSize))
  }, [readingSize])
  useEffect(() => {
    if (!cardFocused || mode !== 'cards') return
    const exit = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (event.target instanceof HTMLElement && event.target.closest('textarea,input,select,[contenteditable]')) return
      setCardFocused(false)
    }
    window.addEventListener('keydown', exit)
    return () => window.removeEventListener('keydown', exit)
  }, [cardFocused, mode])
  const [refinements, setRefinements] = useState<Record<string, KnowledgeCardRefinement | 'pending' | undefined>>({})
  const [applying, setApplying] = useState(false)
  const pending = cardDetail && cardDetail.id === activeCardId ? refinements[cardDetail.id] : undefined
  const refiningCard = pending === 'pending'
  const refinement = pending && pending !== 'pending' && pending.baseRevision === cardDetail?.revisionCount ? pending : null
  const updateRefinement = (id: string, draft?: KnowledgeCardRefinement | 'pending') =>
    setRefinements((previous) => ({ ...previous, [id]: draft }))
  const [editingPath, setEditingPath] = useState(false)
  const [editingLinks, setEditingLinks] = useState(false)
  const [targetId, setTargetId] = useState('')
  const [edgeType, setEdgeType] = useState<NonNullable<RelationEdit['type']>>('related')
  const [savingEdge, setSavingEdge] = useState(false)
  const [pathDomain, setPathDomain] = useState('待整理')
  const [pathSection, setPathSection] = useState('')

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

  useEffect(() => setMode(initialMode), [initialMode])

  useEffect(() => {
    if (!activeCardId) {
      setCardDetail(null)
      return
    }
    let stale = false
    void window.zhiji
      .getCard(activeCardId)
      .then((card) => {
        if (stale) return
        setCardDetail(card)
      })
      .catch((error) => notify(errorMessage(error), 'error'))
    return () => { stale = true }
  }, [activeCardId, notify])

  useEffect(() => {
    if (!cardDetail) return
    setSelectedDomain(knowledgeDomainForPath(cardDetail.knowledgePath))
    setPathDomain(knowledgeDomainForPath(cardDetail.knowledgePath))
    setPathSection(cardDetail.knowledgePath[2] ?? '')
    setEditingPath(false)
    setEditingLinks(false)
    setTargetId('')
    setEdgeType('related')
  }, [cardDetail])

  const normalized = query.trim().toLocaleLowerCase()
  const sourceCategoryCounts = useMemo(() => {
    const counts: Record<SourceCategory, number> = { paper: 0, wechat: 0, xiaohongshu: 0, douyin: 0, other: 0 }
    for (const source of sources) counts[sourceCategoryFor(source)] += 1
    return counts
  }, [sources])
  const activeSourceCategory = sourceCategory ??
    sourceCategories.find((category) => sourceCategoryCounts[category.id] > 0)?.id ?? 'paper'
  const visibleSourceCategories = sourceCategories.filter(
    (category) => category.id !== 'other' || sourceCategoryCounts.other > 0
  )
  const visibleSources = useMemo(() => sources.filter((source) => {
    if (sourceCategoryFor(source) !== activeSourceCategory) return false
    return !normalized || `${source.title} ${source.excerpt ?? ''}`.toLocaleLowerCase().includes(normalized)
  }), [activeSourceCategory, normalized, sources])
  const visibleCards = useMemo(
    () => normalized
      ? cards.filter((card) => `${card.title} ${card.aliases.join(' ')} ${card.summary} ${card.knowledgePath.join(' ')}`.toLocaleLowerCase().includes(normalized))
      : cards,
    [cards, normalized]
  )
  const domainGroups = useMemo(() => {
    const grouped = new Map<string, KnowledgeCardSummary[]>()
    for (const card of visibleCards) {
      const domain = knowledgeDomainForPath(card.knowledgePath)
      grouped.set(domain, [...(grouped.get(domain) ?? []), card])
    }
    const knownOrder = [...KNOWLEDGE_TAXONOMY.map((branch) => branch.domain), '待整理']
    return [...grouped.entries()]
      .sort(([left], [right]) => {
        const leftIndex = knownOrder.indexOf(left)
        const rightIndex = knownOrder.indexOf(right)
        return (leftIndex < 0 ? 99 : leftIndex) - (rightIndex < 0 ? 99 : rightIndex) || left.localeCompare(right, 'zh-CN')
      })
  }, [visibleCards])
  const activeDomain = selectedDomain && domainGroups.some(([domain]) => domain === selectedDomain)
    ? selectedDomain
    : domainGroups[0]?.[0] ?? null
  const domainCards = domainGroups.find(([domain]) => domain === activeDomain)?.[1] ?? []
  const currentBranch = KNOWLEDGE_TAXONOMY.find((branch) => branch.domain === pathDomain)
  const relations = cardDetail?.relations ?? []
  const filtered = relations.filter(r => !filter || relationLabel(r) === filter)
  const neighborhoodRelations = filtered.slice(mapPage * 12, mapPage * 12 + 12)
  const preview = neighborhoodRelations.find(r => r.id === highlight)
  const neighborhoodPositions = relationPositionsFor(neighborhoodRelations.length)
  const relationKinds = [...new Set(relations.map(relationLabel))]

  useEffect(() => {
    if (mode !== 'cards' || activeCardId || domainCards.length === 0) return
    onOpenCard(domainCards[0].id)
  }, [activeCardId, domainCards, mode, onOpenCard])

  useEffect(() => {
    if (mode !== 'cards' || !normalized) return
    const activeStillMatches = visibleCards.some((card) => card.id === activeCardId)
    if (activeStillMatches) return
    if (visibleCards.length === 0 && !activeCardId) return
    onOpenCard(visibleCards[0]?.id ?? null)
  }, [activeCardId, mode, normalized, onOpenCard, visibleCards])

  const switchMode = (next: 'sources' | 'cards'): void => {
    setMode(next)
    onModeChange(next)
    if (next === 'sources') {
      setMapFocused(false)
      setCardFocused(false)
      onOpenCard(null)
    }
  }

  const selectDomain = (domain: string, nextCards: KnowledgeCardSummary[]): void => {
    setSelectedDomain(domain)
    if (nextCards[0]) onOpenCard(nextCards[0].id)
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

  const saveKnowledgePath = async (): Promise<void> => {
    if (!cardDetail) return
    const branch = KNOWLEDGE_TAXONOMY.find((entry) => entry.domain === pathDomain)
    const knowledgePath = branch
      ? [branch.root, branch.domain, pathSection || branch.sections[0]]
      : ['待整理']
    try {
      const updated = await window.zhiji.updateCardKnowledgePath({ cardId: cardDetail.id, knowledgePath })
      setCardDetail((current) => current?.id === updated.id ? updated : current)
      await load()
      notify('知识地址已更新', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    }
  }

  const existingLink = cardDetail?.relations.find((edge) => edge.cardId === targetId)
  const acceptHint = async (hint: EdgeHint) => {
    if (!cardDetail || savingEdge || ![hint.from, hint.to].includes(cardDetail.id)) return
    setSavingEdge(true)
    try {
      const result = await window.zhiji.editRelation({ cardId: hint.from, otherId: hint.to, type: hint.type,
        evidence: hint.evidence, sourceId: hint.sourceId, expectedEdgeId: hint.edgeId })
      const updated = result.id === cardDetail.id ? result : await window.zhiji.getCard(cardDetail.id)
      setCardDetail(current => current?.id === cardDetail.id ? updated : current)
      await load()
      notify('关联已确认，依据已保留', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally { setSavingEdge(false) }
  }
  const editEdge = async (type: RelationEdit['type']): Promise<void> => {
    if (!cardDetail || !targetId || savingEdge) return
    setSavingEdge(true)
    try {
      const next = await window.zhiji.editRelation({ cardId: cardDetail.id, otherId: targetId, type })
      setCardDetail((current) => current?.id === next.id ? next : current)
      await load()
      notify(type ? '关系已更新' : '已解除关联，两张卡都保留', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setSavingEdge(false)
    }
  }

  const refineCurrentCard = async (): Promise<void> => {
    if (!cardDetail || refiningCard || refinement || applying) return
    updateRefinement(cardDetail.id, 'pending')
    try {
      const next = await window.zhiji.refineKnowledgeCard({ cardId: cardDetail.id })
      if (next.cardId !== cardDetail.id) throw new Error('草稿不属于当前知识卡，已忽略')
      updateRefinement(next.cardId, next)
    } catch (error) {
      updateRefinement(cardDetail.id)
      notify(errorMessage(error), 'error')
    }
  }

  const applyRefinement = async (): Promise<void> => {
    if (!refinement || applying || refinement.cardId !== activeCardId) return
    setApplying(true)
    try {
      const updated = await window.zhiji.applyKnowledgeCardRefinement(refinement)
      setCardDetail((current) => current?.id === updated.id ? updated : current)
      updateRefinement(updated.id)
      await load()
      notify('知识卡已深化，旧版本仍保留在修订记录中', 'success')
    } catch (error) {
      notify(errorMessage(error), 'error')
    } finally {
      setApplying(false)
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
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索知识与来源" />
        </label>
      </header>

      <div className={mode === 'sources' ? 'library-body with-source-categories' : `library-body knowledge-atlas${mapFocused ? ' is-map-focused' : ''}${cardFocused && cardDetail ? ' is-card-focused' : ''}`}>
        {mode === 'sources' && (
          <nav className="source-category-nav" aria-label="信息源分类">
            <p>来源类型</p>
            {visibleSourceCategories.map((category) => {
              const Icon = category.icon
              const active = category.id === activeSourceCategory
              return (
                <button
                  type="button"
                  className={active ? 'is-active' : ''}
                  aria-current={active ? 'page' : undefined}
                  key={category.id}
                  onClick={() => setSourceCategory(category.id)}
                >
                  <Icon size={15} />
                  <span>{category.label}</span>
                  <small>{sourceCategoryCounts[category.id]}</small>
                </button>
              )
            })}
          </nav>
        )}

        {mode === 'cards' && (
          <nav className="knowledge-domain-nav page-scroll" aria-label="知识领域">
            <div className="domain-nav-heading">
              <MapIcon size={17} />
              <span>知识版图</span>
            </div>
            <p>按稳定地址归档</p>
            {domainGroups.map(([domain, nextCards], index) => {
              const Icon = domain === '待整理' ? CircleDot : domainIcons[index % domainIcons.length]
              const active = domain === activeDomain
              const isolated = nextCards.filter((card) => card.relationCount === 0).length
              return (
                <button
                  type="button"
                  className={active ? 'is-active' : ''}
                  aria-current={active ? 'page' : undefined}
                  key={domain}
                  onClick={() => selectDomain(domain, nextCards)}
                >
                  <span className="domain-icon">
                    <Icon size={15} />
                    <i>{String(index + 1).padStart(2, '0')}</i>
                  </span>
                  <span className="domain-copy">
                    <strong>{domain}</strong>
                    <small>{isolated > 0 ? `${isolated} 张待连接` : '关系已建立'}</small>
                  </span>
                  <b>{nextCards.length}</b>
                </button>
              )
            })}
            <div className="domain-nav-footnote">
              <Link2 size={14} />
              <span>{cards.filter((card) => card.relationCount === 0).length} 张卡尚未建立关系</span>
            </div>
          </nav>
        )}

        {mode === 'sources' && (
          <div className="library-list page-scroll">
            {visibleSources.map((source) => (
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
            {visibleSources.length === 0 && (
              <div className="center-empty compact-empty">
                <Library size={26} />
                <h2>{query ? '没有匹配内容' : `还没有${sourceCategories.find((category) => category.id === activeSourceCategory)?.label ?? ''}来源`}</h2>
                <p>{query ? '清空筛选词再看看。' : '导入后会自动归到这里。'}</p>
              </div>
            )}
          </div>
        )}

        {mode === 'cards' && (
          <main className="knowledge-atlas-main library-list page-scroll">
            {cardDetail ? (
              <>
                <header className="atlas-context-header">
                  <div>
                    <div className="knowledge-breadcrumb" aria-label="知识地址">
                      {cardDetail.knowledgePath.map((part) => (
                        <span key={part}>{part}<ChevronRight size={12} /></span>
                      ))}
                    </div>
                    <h2>{cardDetail.title}</h2>
                  </div>
                  <div className="map-tools">
                    {research?.hints.length ? <button className="text-button" onClick={() =>
                      document.querySelector<HTMLElement>('.edge-suggestions button')?.focus()
                    }><GitBranch size={14} />{research.hints.length} 条线索</button> : null}
                    {cards.length > 1 && <button className="text-button" aria-pressed={finding} onClick={() => setFinding(!finding)}>
                      <Link2 size={14} />{finding ? '返回关系图' : '查路径'}
                    </button>}
                  </div>
                </header>

                {finding ? <ConnectionFinder key={cardDetail.id} card={cardDetail} cards={cards}
                  onOpen={id => { setQuery(''); setFinding(false); onOpenCard(id) }} /> : <section
                  className={`knowledge-neighborhood relation-count-${Math.min(neighborhoodRelations.length, 12)} relation-density-${neighborhoodRelations.length > 8 ? 'dense' : neighborhoodRelations.length > 5 ? 'medium' : 'sparse'}`}
                  aria-label={`${cardDetail.title}的局部关系图`}
                >
                  <div className="atlas-field-caption">
                    <GitBranch size={14} />
                    <select aria-label="筛选关系" value={filter} onChange={event => { setFilter(event.target.value); setMapPage(0) }}>
                      <option value="">全部关系 · {relations.length}</option>
                      {relationKinds.map(label => <option key={label} value={label}>{label} · {relations.filter(r => relationLabel(r) === label).length}</option>)}
                    </select>
                    {filtered.length > 12 && <>
                      <button disabled={!mapPage} onClick={() => setMapPage(mapPage - 1)} aria-label="上一组关联">‹</button>
                      {mapPage + 1}/{Math.ceil(filtered.length/12)}
                      <button disabled={(mapPage + 1) * 12 >= filtered.length} onClick={() => setMapPage(mapPage + 1)} aria-label="下一组关联">›</button>
                    </>}
                  </div>
                  <button
                    type="button"
                    className="atlas-focus-toggle"
                    aria-pressed={mapFocused}
                    onClick={() => setMapFocused((value) => !value)}
                  >
                    {mapFocused ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                    <span>{mapFocused ? '退出专注' : '专注图谱'}</span>
                  </button>
                  <svg className="atlas-coordinate-grid" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                    <defs>
                      <pattern id="atlas-dot-grid" width="4" height="7" patternUnits="userSpaceOnUse">
                        <circle cx="0.8" cy="0.8" r="0.18" />
                      </pattern>
                    </defs>
                    <rect x="0" y="0" width="100" height="100" />
                    <ellipse className="atlas-orbit atlas-orbit-inner" cx="50" cy="50" rx="33" ry="31" />
                    <ellipse className="atlas-orbit atlas-orbit-outer" cx="50" cy="50" rx="40" ry="38" />
                    <path d="M 7 50 H 93 M 50 9 V 91" />
                  </svg>
                  <svg className="neighborhood-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                    {neighborhoodRelations.map((relation, index) => {
                      const position = neighborhoodPositions[index]
                      return (
                        <g className={`relation-tone-${relationTone(relation.relationType)}${preview?.id === relation.id ? ' is-highlighted' : ''}`} key={relation.id}>
                          <path d={relationCurve(position)} />
                          <circle cx={position.x} cy={position.y} r="0.75" />
                        </g>
                      )
                    })}
                  </svg>
                  {neighborhoodRelations.map((relation, index) => {
                    const position = neighborhoodPositions[index]
                    const neighbor = cards.find((card) => card.id === relation.cardId)
                    const labelX = 50 + (position.x - 50) * 0.61
                    const labelY = 50 + (position.y - 50) * 0.61
                    return (
                      <div className={`relation-map-group relation-tone-${relationTone(relation.relationType)}`} key={relation.id}>
                        <div
                          className="relation-map-item"
                          data-node-variant={index % 4}
                          style={{ left: `${position.x}%`, top: `${position.y}%` }}
                        >
                          <button type="button" title={`${relationLabel(relation)} · ${relation.title}`}
                            onMouseEnter={() => setHighlight(relation.id)} onMouseLeave={() => setHighlight('')}
                            onFocus={() => setHighlight(relation.id)} onBlur={() => setHighlight('')}
                            onClick={() => { setQuery(''); onOpenCard(relation.cardId) }}>
                            <span className="relation-node-index">{String(index + 1).padStart(2, '0')}</span>
                            <strong>{relation.title}</strong>
                            <small>{neighborhoodRelations.length > 8 ? relationLabel(relation) : `${neighbor?.knowledgePath[2] ?? '相关知识'} · ${neighbor?.sourceCount ?? 0} 来源`}</small>
                          </button>
                        </div>
                        <span className="relation-edge-label" style={{ left: `${labelX}%`, top: `${labelY}%` }}>
                          {relationLabel(relation)}
                        </span>
                      </div>
                    )
                  })}
                  <div className="current-map-node">
                    <span><CircleDot size={15} /> 当前知识</span>
                    <strong>{cardDetail.title}</strong>
                    <small>{cardDetail.knowledgePath.at(-1)} · {cardDetail.sourceCount} 来源 · 学过 {cardDetail.learningCount} 次</small>
                  </div>
                  {neighborhoodRelations.length === 0 && (
                    <div className="empty-neighborhood-note">
                      <Link2 size={15} />
                      <span>这张卡还没有显式关系</span>
                    </div>
                  )}
                  {preview && <div className="edge-inspector">
                    <strong>{preview.direction === 'incoming' ? preview.title : cardDetail.title} · {relationNames[preview.relationType as keyof typeof relationNames]} · {preview.direction === 'incoming' ? cardDetail.title : preview.title}</strong>
                    <span>{preview.evidence || cards.find(c => c.id === preview.cardId)?.summary}</span>
                  </div>}
                </section>}

                <section className="domain-card-index">
                  <header>
                    <div>
                      <p>{activeDomain}知识目录</p>
                      <span>{normalized ? `找到 ${domainCards.length} 张卡` : '按最近更新排列'}</span>
                    </div>
                    <small>{domainCards.length} 张卡 · {domainCards.filter((card) => card.relationCount === 0).length} 张待连接</small>
                  </header>
                  <div>
                    {domainCards.map((card, index) => (
                      <button
                        className={activeCardId === card.id ? 'library-card-row is-active' : 'library-card-row'}
                        key={card.id}
                        onClick={() => onOpenCard(card.id)}
                      >
                        <span className="card-directory-index">{String(index + 1).padStart(2, '0')}</span>
                        <span className="card-directory-copy">
                          <span className="card-title-line">
                            <strong>{card.title}</strong>
                            <span>{card.sourceCount} 来源</span>
                          </span>
                          <p>{card.summary}</p>
                          <span className="card-meta-line">
                            <span><GitBranch size={13} /> {card.relationCount} 关联</span>
                            <span>更新于 {formatDate(card.updatedAt)}</span>
                          </span>
                        </span>
                        <ChevronRight className="card-directory-arrow" size={16} />
                      </button>
                    ))}
                  </div>
                </section>
              </>
            ) : (
              <div className="center-empty compact-empty">
                <MapIcon size={28} />
                <h2>{query ? '没有匹配的知识' : '还没有知识卡'}</h2>
                <p>{query ? '换一个关键词再看看。' : '完成一次陪读后，知识会在这里形成地址和关系。'}</p>
              </div>
            )}
          </main>
        )}

        {cardDetail && mode === 'cards' && (
          <aside key={cardDetail.id} className="card-detail atlas-card-detail page-scroll" style={{ '--card-reading-size': `${readingSize}px` } as CSSProperties}>
            <div className="card-detail-kicker">
              <span>知识卡</span>
              <div className="card-detail-actions">
                {cardFocused && (
                  <div className="card-font-tools" role="group" aria-label="知识卡字号">
                    <button aria-label="缩小知识卡字号" disabled={readingSize <= 16} onClick={() => setReadingSize(readingSize - 2)}>A−</button>
                    <button title="恢复默认字号" aria-label="恢复默认字号" onClick={() => setReadingSize(18)}>{readingSize} px</button>
                    <button aria-label="放大知识卡字号" disabled={readingSize >= 24} onClick={() => setReadingSize(readingSize + 2)}>A+</button>
                  </div>
                )}
                <button type="button" disabled={refiningCard || !!refinement || applying} onClick={() => void refineCurrentCard()}>
                  {refiningCard ? <LoaderCircle className="is-spinning" size={14} /> : <Sparkles size={14} />}
                  {refiningCard ? '正在深化' : 'AI 深化'}
                </button>
                <button type="button" aria-pressed={cardFocused} onClick={() => setCardFocused((value) => !value)}>
                  {cardFocused ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                  {cardFocused ? '返回版图' : '专注阅读'}
                </button>
              </div>
            </div>
            <h2>{cardDetail.title}</h2>
            {cardDetail.aliases.length > 0 && <p className="card-aliases">别名：{cardDetail.aliases.join('、')}</p>}

            <section className="knowledge-address-panel">
              <div>
                <span>知识地址</span>
                <button type="button" onClick={() => setEditingPath((value) => !value)}>
                  {editingPath ? <X size={13} /> : <PencilLine size={13} />}
                  {editingPath ? '取消' : '调整位置'}
                </button>
              </div>
              {!editingPath ? (
                <p className="knowledge-address-crumbs">
                  {[...cardDetail.knowledgePath.filter((part) => part !== cardDetail.title), cardDetail.title].map((part, index, path) => (
                    <span key={`${part}-${index}`}>{part}{index < path.length - 1 ? <ChevronRight size={11} /> : null}</span>
                  ))}
                </p>
              ) : (
                <div className="knowledge-path-editor">
                  <label>
                    领域
                    <select
                      value={pathDomain}
                      onChange={(event) => {
                        const nextDomain = event.target.value
                        const nextBranch = KNOWLEDGE_TAXONOMY.find((branch) => branch.domain === nextDomain)
                        setPathDomain(nextDomain)
                        setPathSection(nextBranch?.sections[0] ?? '')
                      }}
                    >
                      {KNOWLEDGE_TAXONOMY.map((branch) => <option key={branch.domain}>{branch.domain}</option>)}
                      <option>待整理</option>
                    </select>
                  </label>
                  {currentBranch && (
                    <label>
                      分支
                      <select value={pathSection} onChange={(event) => setPathSection(event.target.value)}>
                        {currentBranch.sections.map((section) => <option key={section}>{section}</option>)}
                      </select>
                    </label>
                  )}
                  <button type="button" className="save-path-button" onClick={() => void saveKnowledgePath()}>
                    <Save size={14} /> 保存地址
                  </button>
                </div>
              )}
            </section>

            {refinement && (
              <section className="knowledge-refinement-preview" aria-label="AI 深化草稿">
                <header>
                  <div>
                    <span><Sparkles size={14} /> 深化草稿</span>
                    <small>确认后才会替换当前正文，原版本会保留。</small>
                  </div>
                  <div>
                    <button type="button" disabled={applying} onClick={() => updateRefinement(cardDetail.id)}>取消</button>
                    <button type="button" disabled={applying} className="confirm-refinement" onClick={() => void applyRefinement()}>
                      <Check size={14} />采用草稿
                    </button>
                  </div>
                </header>
                <KnowledgeBodyView body={refinement.body} />
                {refinement.relationTitles.length > 0 && (
                  <div className="refinement-links">
                    <strong>建议关联，点击移除</strong>
                    {refinement.relationTitles.map((title) => (
                      <button key={title} disabled={applying} aria-label={`移除建议关联 ${title}`}
                        onClick={() => updateRefinement(cardDetail.id, {
                          ...refinement, relationTitles: refinement.relationTitles.filter((name) => name !== title)
                        })}>{title}<X size={13} /></button>
                    ))}
                  </div>
                )}
              </section>
            )}

            <CardNotebook card={cardDetail} research={research} saving={savingEdge} onAccept={acceptHint} onOpenSource={onOpenSource} />

              <section className="detail-section knowledge-pathways">
                <div className="knowledge-pathways-heading">
                  <h3>关联知识</h3>
                  <button type="button" className="text-button" aria-expanded={editingLinks}
                    disabled={cards.length < 2 || savingEdge} onClick={() => setEditingLinks(!editingLinks)}>
                    <Link2 size={14} />{editingLinks ? '收起' : '编辑关联'}
                  </button>
                </div>
                {editingLinks && (
                  <form className="edge-editor" onSubmit={(event) => { event.preventDefault(); void editEdge(edgeType) }}>
                    <strong>{cardDetail.title}</strong>
                    <select aria-label="关系类型" value={edgeType} onChange={(event) =>
                      setEdgeType(event.target.value as NonNullable<RelationEdit['type']>)}>
                      {Object.entries(relationNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                    <select aria-label="关联到知识卡" required value={targetId} onChange={(event) => setTargetId(event.target.value)}>
                      <option value="">选择另一张卡</option>
                      {cards.filter((card) => card.id !== cardDetail.id).map((card) => (
                        <option key={card.id} value={card.id}>{card.title}</option>
                      ))}
                    </select>
                    {existingLink && <small>已有关系：{relationLabel(existingLink)}「{existingLink.title}」</small>}
                    <div>
                      <button className="button primary compact" disabled={!targetId || savingEdge} type="submit">
                        {existingLink ? '替换关系' : '建立关系'}
                      </button>
                      {existingLink && <button type="button" className="text-button" disabled={savingEdge}
                        onClick={() => void editEdge(null)}>解除关联</button>}
                    </div>
                  </form>
                )}
                {!editingLinks && !cardDetail.relations.length &&
                  <p className="empty-detail-copy">{cards.length < 2 ? '有了第二张卡就可以建立关联。' : '还没有关联。选择另一张卡，标出它们的关系。'}</p>}
                <div className="knowledge-pathway-list">
                  {cardDetail.relations.map((relation) => (
                    <button
                      aria-label={relation.title}
                      className={`relation-tone-${relationTone(relation.relationType)}`}
                      key={relation.id}
                      onClick={() => { setQuery(''); onOpenCard(relation.cardId) }}
                    >
                      <span className="knowledge-pathway-relation">{relationLabel(relation)}</span>
                      <span className="knowledge-pathway-copy">
                        <strong>{relation.title}</strong>
                        <small>{relation.evidence ? '依据：' + relation.evidence : cards.find((card) => card.id === relation.cardId)?.summary || '打开这张知识卡继续理解。'}</small>
                      </span>
                      <ArrowUpRight size={15} />
                    </button>
                  ))}
                </div>
              </section>

            <section className="detail-section provenance-section">
              <h3>来源轨迹</h3>
              {cardDetail.sources.length === 0 && <p className="empty-detail-copy">尚未记录来源。</p>}
              {cardDetail.sources.map((source, index) => (
                <button key={source.sourceId} onClick={() => onOpenSource(source.sourceId, source.quote)}>
                  <span className="source-sequence">{String(index + 1).padStart(2, '0')}</span>
                  <span>
                    <strong>{source.sourceTitle}</strong>
                    <small>{platformLabel(source.platform)} · {formatDate(source.lastLearnedAt)}</small>
                    {source.quote ? <q>{cardFocused ? source.quote : source.quote.slice(0, 110)}</q> : null}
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
