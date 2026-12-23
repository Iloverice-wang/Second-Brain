import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import type { ZhijiDatabase } from './database'
import type { SourceService } from './source-service'
import type { RelationEdit } from '../shared/types'

const concepts: [string, string, string, NonNullable<RelationEdit['type']>][] = [
  ['草稿模型', 'Draft model', '先以较低成本提出一串候选。草稿越长并不一定越快，错误位置之后的工作可能被丢弃。', 'uses'],
  ['目标模型', 'Target model', '决定最终的生成分布，负责检查候选。它的验证成本和草稿生成成本都要计入端到端延迟。', 'uses'],
  ['并行验证', 'Parallel verification', '已知候选序列后，目标模型可以在一次前向中计算各位置的条件分布。因果掩码仍然限制每个位置只能看到之前的词。', 'uses'],
  ['接受率', 'Acceptance rate', '候选中被接受的比例。相同接受率下，草稿生成成本和硬件利用率不同，实测速度仍可能不同。', 'related'],
  ['自回归解码', 'Autoregressive decoding', '按先后顺序生成，每一步以已有前缀为条件。例如先生成“机器”，下一个词才以“机器”为前缀。', 'compares'],
  ['拒绝采样', 'Rejection sampling', '按目标分布和提议分布之间的差异决定是否接受候选。精确投机采样在拒绝时还需使用校正后的分布。', 'uses'],
  ['推理延迟', 'Inference latency', '从收到请求到产生结果需要的时间。首个 token 等待时间和之后每个 token 的等待时间是两个不同指标。', 'related'],
  ['前缀', 'Prefix', '已经确定的一段上下文。候选被拒后，不能直接沿用以被拒词为条件生成的后续草稿。', 'related'],
  ['贪心解码', 'Greedy decoding', '每次选当前概率最大的词。验证贪心解码的候选可比较最大概率词是否相同，但随机采样需要额外的概率校正。', 'compares'],
  ['因果注意力', 'Causal attention', '通过掩码避免一个位置读取未来信息，使同一批候选的概率可以并行计算而不泄漏后面的词。', 'related']
]

export function seedCourseDemo(db: ZhijiDatabase, sources: SourceService): void {
  const overview = '投机解码先让低成本的草稿模型提出多个候选，再由目标模型并行验证。若前三个候选只有前两个正确，就保留这两个，再由目标模型修正第三个。只有节省的串行步骤足以抵消起草与验证开销时，推理才会更快。'
  const source = db.createSource({ kind: 'text', platform: 'local', title: '课程示例 · 投机解码为什么能加速？' })
  const dir = sources.sourceDirectory(source.id)
  const textPath = join(dir, 'article.txt')
  const archivedHtmlPath = join(dir, 'article.html')
  const paragraphs = [overview, ...concepts.map(([title, alias, text]) => `${title}（${alias}）：${text}`)]
  const content = paragraphs.join('\n\n')
  writeFileSync(textPath, content)
  writeFileSync(archivedHtmlPath, paragraphs.map((text, i) => `<p data-source-anchor="${i}">${text}</p>`).join(''))
  db.updateSource(source.id, { status: 'ready', content, textPath, archivedHtmlPath, wordCount: content.length, excerpt: overview })
  const make = (title: string, alias: string, body: string) => db.saveCardDraft({ decision: 'create', draft: {
    title, aliases: [alias], body, relationTitles: [], sourceId: source.id, anchor: { quote: body },
    suggestedExistingCardId: null, suggestedExistingCardTitle: null, confidence: 1
  } })
  const neighbors = concepts.map(([title, alias, body]) => make(title, alias, body))
  const center = make('投机解码', 'Speculative Decoding', overview)
  concepts.forEach(([, , , type], i) => {
    const card = neighbors[i]
    if (card.knowledgePath[0] === '待整理') db.updateCardKnowledgePath({
      cardId: card.id, knowledgePath: ['人工智能', '大模型推理', '投机解码']
    })
    db.editRelation({ cardId: center.id, otherId: card.id, type })
  })
  const example = '投机解码依赖因果注意力。验证候选时，每个位置只能看到已经确定的前缀和它之前的候选，不能偷看后面的词。'
  const extra = db.createSource({ kind: 'text', platform: 'local', title: '课程笔记 · 并行验证时能看到哪些词？' })
  const extraDir = sources.sourceDirectory(extra.id)
  const extraText = join(extraDir, 'article.txt')
  const extraHtml = join(extraDir, 'article.html')
  writeFileSync(extraText, example)
  writeFileSync(extraHtml, `<p data-source-anchor="0">${example}</p>`)
  db.updateSource(extra.id, { status: 'ready', content: example, textPath: extraText, archivedHtmlPath: extraHtml, wordCount: example.length, excerpt: example })
  db.saveCardDraft({ decision: 'supplement', cardId: center.id, draft: {
    title: center.title, aliases: [], body: example, relationTitles: [], sourceId: extra.id, anchor: { quote: example },
    suggestedExistingCardId: center.id, suggestedExistingCardTitle: center.title, confidence: 1
  } })
  db.saveSourceAnalysis({ sourceId: extra.id, drafts: [], status: 'ready', suggestedTitle: null, updatedAt: new Date().toISOString(), error: null })
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  db.completeLearning(source.id, [center.id], yesterday)
  db.saveSourceAnalysis({ sourceId: source.id, drafts: [], status: 'ready', suggestedTitle: null, updatedAt: new Date().toISOString(), error: null })
}
