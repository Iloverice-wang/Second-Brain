import { describe, expect, it } from 'vitest'
import type { PaperLayoutPage, PaperReadingBlock } from '../../../shared/types'
import {
  inferPaperVisualSlices,
  paperBlockDocumentOrders,
  paperBlockCoveredByVisual,
  paperBlockLooksLikeTable,
  paperBlocksContinueSentence,
  paperBlockGapBefore,
  paperEquationHtml,
  paperHeadingInfo,
  paperTitleHeadingIndexes,
  paperRunInHeading,
  paperRunInHeadingLabel,
  shouldRenderPaperPageHeading,
  stripTranslatedRunInHeading,
  translatedPaperRunInHeading,
  paperVisualInkBounds,
  paperTableBottomRule,
  paperTranslationHtml,
  uniquePaperCaptionBlocks
} from './LearningWorkspace'

const page: PaperLayoutPage = {
  pageNumber: 5,
  width: 612,
  height: 792,
  imageAsset: 'paper-pages/page-005.png'
}

const block = (x: number, y: number, width: number, height: number): PaperReadingBlock => ({
  index: y,
  pageNumber: 5,
  kind: 'paragraph',
  english: 'A sufficiently long translated body paragraph.',
  chinese: '一段正文。',
  x,
  y,
  width,
  height,
  fontSize: 9.5,
  lineHeight: 11.4,
  backgroundColor: '#ffffff',
  textColor: '#171a18',
  status: 'ready',
  error: null
})

describe('structured paper formatting', () => {
  it('keeps one document title and leaves Abstract directly above its body', () => {
    expect(shouldRenderPaperPageHeading(1, 'Qwen2.5-VL Technical Report', 'Qwen2.5-VL Technical Report')).toBe(false)
    expect(shouldRenderPaperPageHeading(1, 'Abstract', 'Qwen2.5-VL Technical Report')).toBe(true)
    expect(shouldRenderPaperPageHeading(2, 'Qwen2.5-VL Technical Report', 'Qwen2.5-VL Technical Report')).toBe(true)
    expect([...paperTitleHeadingIndexes(1, [
      { text: 'ViSpec: Accelerating Vision-Language Models with' },
      { text: 'Vision-Aware Speculative Decoding' },
      { text: 'Abstract' },
      { text: '1 Introduction' }
    ], 'ViSpec: Accelerating Vision-Language Models with Vision-Aware Speculative Decoding')]).toEqual([0, 1])
  })

  it('keeps original English section and subsection headings with their hierarchy', () => {
    expect(paperHeadingInfo('V. D ATA C OLLECTION AND T RAINING R ECIPE')).toEqual({
      text: 'V. DATA COLLECTION AND TRAINING RECIPE',
      level: 2
    })
    expect(paperHeadingInfo('B. Language and high-level policies')).toEqual({
      text: 'B. Language and high-level policies',
      level: 3
    })
    expect(paperHeadingInfo('2 Related Work')).toEqual({ text: '2 Related Work', level: 2 })
    expect(paperHeadingInfo('3 Method')).toEqual({ text: '3 Method', level: 2 })
    expect(paperHeadingInfo('3.1 Problem Formulation')).toEqual({ text: '3.1 Problem Formulation', level: 3 })
    expect(paperHeadingInfo('4.2. System2: Vision-Language Model based Planning via Pixel Grounding')).toEqual({
      text: '4.2. System2: Vision-Language Model based Planning via Pixel Grounding',
      level: 3
    })
    expect(paperHeadingInfo('3.6 million navigation data samples across different navigation')).toBeNull()
    expect(paperHeadingInfo('1 The University of Hong Kong 2 Beihang University 3 Peking University')).toBeNull()
    expect(paperHeadingInfo('VLM VLA')).toBeNull()
    expect(paperHeadingInfo('10 25 50')).toBeNull()
    expect(paperHeadingInfo('The model is trained on a diverse mixture.')).toBeNull()
    expect(paperHeadingInfo('2. For a VLA model with a chunk size of m, the response')).toBeNull()
  })

  it('shows translated run-in subsection labels with the original English name', () => {
    expect(paperRunInHeading('Vision-Language-Action Models. Vision-Language-Action models extend VLMs.'))
      .toBe('Vision-Language-Action Models.')
    expect(paperRunInHeading('VLM-Driven Memory with VLAs. To enhance memory, recent methods add a planner.'))
      .toBe('VLM-Driven Memory with VLAs.')
    expect(paperRunInHeading('We consider robotic manipulation in a partially observable environment.'))
      .toBeNull()
    expect(stripTranslatedRunInHeading('视觉-语言-动作模型。视觉-语言-动作模型将 VLM 扩展到具身决策。'))
      .toBe('视觉-语言-动作模型将 VLM 扩展到具身决策。')
    expect(translatedPaperRunInHeading('多任务具身导航。具身导航要求智能体根据人类指令在未见环境中导航。'))
      .toBe('多任务具身导航')
    expect(paperRunInHeadingLabel(
      'Multi-Task Embodied Navigation.',
      '多任务具身导航。具身导航要求智能体根据人类指令在未见环境中导航。'
    )).toBe('多任务具身导航（Multi-Task Embodied Navigation）')
    expect(paperRunInHeadingLabel(
      'Embodied Navigation Datasets.',
      '具身导航数据集。为了训练和评估具身导航任务中的策略，已有大量数据集被提出。'
    )).toBe('具身导航数据集（Embodied Navigation Datasets）')
    expect(paperRunInHeadingLabel(
      'Large Language Models for Navigation.',
      '用于导航的大语言模型。大语言模型已被引入机器人导航，以利用其理解与规划能力。'
    )).toBe('用于导航的大语言模型（Large Language Models for Navigation）')
  })

  it('keeps unmatched equations between the surrounding prose instead of moving them to the page end', () => {
    const first = { ...block(48, 80, 250, 80), index: 10, english: 'The model predicts the next token.' }
    const equation = { ...block(48, 180, 250, 30), index: 11, kind: 'equation' as const, english: 'y_i = arg max p(y | Y_i, x)' }
    const last = { ...block(48, 230, 250, 80), index: 12, english: 'This equation defines autoregressive decoding.' }
    const orders = paperBlockDocumentOrders(
      [first, equation, last],
      'The model predicts the next token.\ny_i = arg max_y p(y | Y_i, x)\nThis equation defines autoregressive decoding.'
    )
    expect(orders.get(equation.index)).toBeGreaterThan(orders.get(first.index) ?? 0)
    expect(orders.get(equation.index)).toBeLessThan(orders.get(last.index) ?? Infinity)
  })

  it('recognizes a sentence continued at the top of the next PDF column', () => {
    const first = { ...block(48, 680, 250, 40), index: 10, english: 'The method achieves speedups thanks to the' }
    const second = { ...block(314, 60, 250, 80), index: 11, english: 'reduction of decoding iterations.' }
    expect(paperBlocksContinueSentence(first, second)).toBe(true)
  })

  it('recognizes a sentence continued on the next PDF page', () => {
    const first = { ...block(312, 690, 250, 30), pageNumber: 1, index: 10, english: 'The model supports heterogeneous data for joint' }
    const second = { ...block(48, 57, 250, 80), pageNumber: 2, index: 11, english: 'modeling and integration across navigation tasks.' }
    expect(paperBlocksContinueSentence(first, second)).toBe(true)
  })

  it('crops a figure from an open column instead of copying the entire PDF page', () => {
    const blocks = [
      block(48, 56, 253, 671),
      block(311, 56, 253, 395),
      block(311, 666, 253, 62)
    ]
    const [visual] = inferPaperVisualSlices(page, blocks, ['Fig. 4: Overview of our dataset'])
    expect(visual).toBeDefined()
    expect(visual.x).toBeGreaterThan(300)
    expect(visual.width).toBeLessThan(page.width * 0.6)
    expect(visual.height).toBeLessThan(page.height * 0.42)
  })

  it('never falls back to a whole page when no safe figure region exists', () => {
    const blocks = [block(48, 48, 516, 690)]
    expect(inferPaperVisualSlices(page, blocks, ['Fig. 6: Evaluation tasks'])).toEqual([])
  })

  it('keeps a roman-numbered legacy table as one original image instead of translated prose', () => {
    const tableBlock: PaperReadingBlock = {
      ...block(55, 113, 228, 113),
      english: 'Methods Model-redesign Training-free Modification-free TinyVLA [16] × - - RoboMamba [17] × - - QAIL [18] ✓ × × PD-VLA (ours) ✓ ✓ ✓'
    }
    expect(paperBlockLooksLikeTable(tableBlock)).toBe(true)
    const [visual] = inferPaperVisualSlices(page, [tableBlock, block(53, 252, 247, 240)], [
      'TABLE I: Comparison between different acceleration methods for VLA models.'
    ])
    expect(visual).toBeDefined()
    expect(visual.hideCaption).toBe(true)
    expect(visual.y).toBeLessThan(tableBlock.y)
    expect(visual.x).toBeLessThanOrEqual(tableBlock.x)
    expect(visual.height).toBeGreaterThan(tableBlock.height)
    expect(visual.width).toBeLessThan(page.width * 0.6)
  })

  it('does not render a flattened Qwen configuration row as translated prose', () => {
    const tableRow: PaperReadingBlock = {
      ...block(105, 246, 375, 24),
      english: '112 Full Attention Block Indexes {7, 15, 23, 31} {7, 15, 23, 31} {7, 15, 23, 31}'
    }
    expect(paperBlockLooksLikeTable(tableRow)).toBe(true)
  })

  it('does not mistake citation-heavy related-work prose for a table', () => {
    const prose: PaperReadingBlock = {
      ...block(312, 302, 247, 280),
      english: 'Action chunking predicts and executes a sequence of actions [15], [26]. It samples from learned models [27], [28], while several studies report different outcomes [29], [30].'
    }
    expect(paperBlockLooksLikeTable(prose)).toBe(false)
  })

  it('keeps a long numbered related-work paragraph even when it mentions data and long horizons', () => {
    const prose: PaperReadingBlock = {
      ...block(48, 120, 516, 280),
      english: 'Vision-Language-Action Models. Vision-Language-Action models [3, 4, 6, 36, 37, 38, 39, 40, 41, 42, 43, 44] extend vision-language models to embodied decision making with large-scale robot data. However, most models condition on the current observation and short-term history. Autoregressive models can encode prior tokens as implicit memory, but remain constrained by context length for long-horizon interactions.'
    }
    expect(paperBlockLooksLikeTable(prose)).toBe(false)
  })

  it('finds the original table image between a translated roman-numbered caption and body text', () => {
    const caption: PaperReadingBlock = {
      ...block(54, 50, 245, 44),
      kind: 'caption',
      english: 'TABLE I: Comparison between different acceleration methods for VLA models.'
    }
    const [visual] = inferPaperVisualSlices(page, [
      caption,
      block(53, 252, 247, 470),
      block(312, 88, 247, 640)
    ], [caption.english])
    expect(visual).toBeDefined()
    expect(visual.hideCaption).toBeUndefined()
    expect(visual.x).toBeLessThan(300)
    expect(visual.y).toBeGreaterThan(caption.y)
    expect(visual.y).toBeGreaterThanOrEqual(caption.y + caption.height)
    expect(visual.y + visual.height).toBeLessThan(280)
  })

  it('places Uni-NaVid Table I above its bottom caption and before continued prose', () => {
    const caption: PaperReadingBlock = {
      ...block(312, 123, 253, 49),
      pageNumber: 2,
      kind: 'caption',
      english: 'TABLE I: Task and setting comparison. Uni-NaVid is developed to address four embodied navigation tasks.'
    }
    const continuation = {
      ...block(312, 196, 251, 72),
      pageNumber: 2,
      english: 'navigation samples based on diverse navigation tasks with different simulation environments.'
    }
    const [visual] = inferPaperVisualSlices(
      { ...page, pageNumber: 2 },
      [block(49, 57, 251, 670), caption, continuation, { ...block(312, 280, 251, 156), pageNumber: 2 }],
      [caption.english]
    )
    expect(visual).toBeDefined()
    expect(visual.x).toBeGreaterThan(300)
    expect(visual.y).toBeLessThan(caption.y)
    expect(visual.y + visual.height).toBeLessThanOrEqual(caption.y)
    expect(visual.x + visual.width).toBeLessThanOrEqual(page.width)
  })

  it('keeps a top-captioned algorithm in its original left-column region', () => {
    const caption: PaperReadingBlock = {
      ...block(49, 57, 252, 13),
      index: 20,
      kind: 'caption',
      english: 'Algorithm 1 Online Visual Token Merging'
    }
    const followingEquation = { ...block(78, 509, 223, 33), index: 21, kind: 'equation' as const }
    const rightColumn = { ...block(312, 57, 252, 670), index: 22 }
    const [visual] = inferPaperVisualSlices(page, [caption, followingEquation, rightColumn], [caption.english])
    expect(visual).toBeDefined()
    expect(visual.label).toMatch(/^Algorithm 1/)
    expect(visual.hideCaption).toBe(true)
    expect(visual.disableAutoTrim).toBe(true)
    expect(visual.x).toBeLessThan(100)
    expect(visual.x + visual.width).toBeLessThan(page.width / 2 + 8)
    expect(visual.y).toBeLessThanOrEqual(caption.y)
    expect(visual.y + visual.height).toBeGreaterThan(450)
    expect(visual.y + visual.height).toBeLessThan(followingEquation.y)
  })

  it('separates consecutive tables at the next caption and hides extracted table cells', () => {
    const firstCaption: PaperReadingBlock = {
      ...block(130, 48, 350, 12), kind: 'caption', english: 'TABLE II: Main comparison.'
    }
    const secondCaption: PaperReadingBlock = {
      ...block(53, 160, 506, 20), kind: 'caption', english: 'TABLE III: Ablation study.'
    }
    const tableCells: PaperReadingBlock = {
      ...block(120, 78, 370, 68),
      english: 'Method Success Rate Average 1/5 2/5 3/5 4/5 5/5 94.1 80.0 68.3 61.4 50.5'
    }
    expect(paperBlockLooksLikeTable(tableCells)).toBe(true)
    const visuals = inferPaperVisualSlices(page, [firstCaption, tableCells, secondCaption], [
      firstCaption.english, secondCaption.english
    ])
    const first = visuals.find((visual) => visual.label.startsWith('TABLE II'))
    expect(first).toBeDefined()
    expect(first?.x).toBeLessThan(tableCells.x)
    expect((first?.x ?? 0) + (first?.width ?? 0)).toBeGreaterThan(tableCells.x + tableCells.width)
    expect((first?.y ?? 0) + (first?.height ?? 0)).toBeLessThan(secondCaption.y)
    expect(first && paperBlockCoveredByVisual(tableCells, first)).toBe(true)
  })

  it('anchors a first-page figure immediately above its caption instead of including the paper title', () => {
    const figureCaption: PaperReadingBlock = {
      ...block(53, 348, 506, 20), kind: 'caption', english: 'Fig. 1: Parallel decoding overview.'
    }
    const precedingBody = block(53, 70, 506, 104)
    const [visual] = inferPaperVisualSlices(page, [precedingBody, figureCaption, block(53, 392, 247, 220)], [figureCaption.english])
    expect(visual.y).toBeGreaterThan(165)
    expect(visual.y + visual.height).toBeLessThan(figureCaption.y)
  })

  it('keeps only the genuine numbered caption when later prose references the same figure', () => {
    const realCaption: PaperReadingBlock = {
      ...block(107, 238, 398, 46), index: 40, kind: 'caption', english: 'Figure 3: Memory-dependent manipulation tasks.'
    }
    const proseReference: PaperReadingBlock = {
      ...block(107, 480, 398, 73), index: 43, kind: 'caption', english: 'Fig. 3. Notably, the unseen task is excluded from training.'
    }
    expect(uniquePaperCaptionBlocks([realCaption, proseReference])).toEqual([realCaption])
  })

  it('finds complete NativeMEM visuals on either side of their captions', () => {
    const nativePage = { ...page, pageNumber: 7 }
    const tableOne: PaperReadingBlock = {
      ...block(107, 184, 398, 48), index: 46, pageNumber: 7, kind: 'caption', english: 'Table 1: Task success rates in simulation evaluation.'
    }
    const tableTwo: PaperReadingBlock = {
      ...block(107, 311, 398, 57), index: 47, pageNumber: 7, kind: 'caption', english: 'Table 2: Real-world cumulative task success rates.'
    }
    const afterTables = { ...block(107, 383, 398, 49), index: 48, pageNumber: 7 }
    const visuals = inferPaperVisualSlices(nativePage, [tableOne, tableTwo, afterTables], [tableOne.english, tableTwo.english])
    const first = visuals.find((visual) => visual.label.startsWith('Table 1'))
    const second = visuals.find((visual) => visual.label.startsWith('Table 2'))
    expect(first?.y).toBeLessThan(80)
    expect((first?.y ?? 0) + (first?.height ?? 0)).toBeGreaterThan(170)
    expect((first?.y ?? 0) + (first?.height ?? 0)).toBeLessThan(tableOne.y)
    expect(second?.y).toBeLessThan(250)
    expect((second?.y ?? 0) + (second?.height ?? 0)).toBeGreaterThan(300)
    expect((second?.y ?? 0) + (second?.height ?? 0)).toBeLessThan(tableTwo.y)

    const pdCaption: PaperReadingBlock = {
      ...block(54, 50, 245, 44), index: 3, pageNumber: 7, kind: 'caption', english: 'TABLE I: Comparison between acceleration methods.'
    }
    const pdBody = { ...block(53, 252, 247, 470), index: 4, pageNumber: 7 }
    const [pdTable] = inferPaperVisualSlices(nativePage, [pdCaption, pdBody], [pdCaption.english])
    expect(pdTable.y).toBeGreaterThan(pdCaption.y + pdCaption.height)
    expect(pdTable.y + pdTable.height).toBeLessThan(pdBody.y)
  })

  it('trims only surrounding whitespace while keeping the full rasterized visual', () => {
    const width = 120
    const height = 90
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    for (let y = 12; y <= 78; y += 1) {
      for (let x = 8; x <= 111; x += 1) {
        if (x !== 8 && x !== 111 && y !== 12 && y !== 78) continue
        const offset = (y * width + x) * 4
        pixels[offset] = 20
        pixels[offset + 1] = 20
        pixels[offset + 2] = 20
        pixels[offset + 3] = 255
      }
    }
    const bounds = paperVisualInkBounds(pixels, width, height)
    expect(bounds).not.toBeNull()
    expect(bounds?.x).toBeLessThanOrEqual(8)
    expect(bounds?.y).toBeLessThanOrEqual(12)
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeGreaterThan(111)
    expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeGreaterThan(78)
  })

  it('selects the complete visual nearest its caption without pulling in a distant text line', () => {
    const width = 140
    const height = 120
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    const drawLine = (left: number, right: number, top: number, bottom: number): void => {
      for (let y = top; y <= bottom; y += 1) for (let x = left; x <= right; x += 1) {
        const offset = (y * width + x) * 4
        pixels[offset] = 20
        pixels[offset + 1] = 20
        pixels[offset + 2] = 20
        pixels[offset + 3] = 255
      }
    }
    drawLine(10, 90, 4, 7) // unrelated Keywords/body line
    drawLine(5, 134, 42, 110) // complete figure immediately above its caption
    const bounds = paperVisualInkBounds(pixels, width, height, 'bottom')
    expect(bounds).not.toBeNull()
    expect(bounds?.y).toBeGreaterThan(30)
    expect(bounds?.x).toBeLessThanOrEqual(5)
    expect((bounds?.x ?? 0) + (bounds?.width ?? 0)).toBeGreaterThan(134)
    expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeGreaterThan(110)
  })

  it('keeps every table row instead of reducing a table to its bottom rule', () => {
    const width = 180
    const height = 150
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    const drawRow = (y: number, rowHeight: number, left = 8, right = 171): void => {
      for (let py = y; py < y + rowHeight; py += 1) for (let x = left; x <= right; x += 1) {
        const offset = (py * width + x) * 4
        pixels[offset] = 25
        pixels[offset + 1] = 25
        pixels[offset + 2] = 25
        pixels[offset + 3] = 255
      }
    }
    drawRow(18, 3) // top rule
    drawRow(31, 6, 14, 165)
    drawRow(49, 6, 14, 165)
    drawRow(67, 6, 14, 165)
    drawRow(85, 6, 14, 165)
    drawRow(103, 3) // bottom rule nearest the caption
    const bounds = paperVisualInkBounds(pixels, width, height, 'bottom')
    expect(bounds).not.toBeNull()
    expect(bounds?.y).toBeLessThanOrEqual(18)
    expect((bounds?.y ?? 0) + (bounds?.height ?? 0)).toBeGreaterThan(105)
  })

  it('finds the final horizontal rule of a rasterized table before following prose', () => {
    const width = 100
    const height = 80
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    for (const y of [8, 30, 52]) {
      for (let x = 10; x < 90; x += 1) {
        const offset = (y * width + x) * 4
        pixels[offset] = 0
        pixels[offset + 1] = 0
        pixels[offset + 2] = 0
        pixels[offset + 3] = 255
      }
    }
    // Fragmented prose below the table must not be mistaken for a rule.
    for (let x = 10; x < 25; x += 1) {
      const offset = (68 * width + x) * 4
      pixels[offset] = 0
      pixels[offset + 1] = 0
      pixels[offset + 2] = 0
      pixels[offset + 3] = 255
    }
    expect(paperTableBottomRule(pixels, width, height)).toBe(56)
  })

  it('renders inline and display LaTeX with KaTeX while preserving citations', () => {
    const html = paperTranslationHtml('损失为 \\(L(\\theta)=\\lVert v_\\theta-u\\rVert_2^2\\) [28]。\\[A_t^{\\tau+\\delta}=A_t^\\tau+\\delta v_\\theta\\]')
    expect(html).toContain('class="katex"')
    expect(html).toContain('class="katex-display"')
    expect(html).toContain('paper-inline-citation')
    expect(html).toContain('<math')
  })

  it('renders an original display equation as its own centered formula row', () => {
    const html = paperEquationHtml('\\(L(\\theta)=\\lVert v_\\theta-u\\rVert_2^2\\)')
    expect(html).toContain('class="katex-display"')
    expect(html).toContain('<math')
  })

  it('keeps explicit vertical whitespace while flattening columns into one reading stream', () => {
    const first = block(48, 100, 250, 80)
    const close = block(48, 186, 250, 80)
    const separated = block(48, 230, 250, 80)
    const nextColumn = block(314, 80, 250, 80)
    expect(paperBlockGapBefore(first, close, page.width)).toBe(0)
    expect(paperBlockGapBefore(first, separated, page.width)).toBeGreaterThanOrEqual(18)
    expect(paperBlockGapBefore(first, nextColumn, page.width)).toBe(12)
  })
})
