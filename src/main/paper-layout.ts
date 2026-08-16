import { DOMMatrix, ImageData, Path2D, createCanvas } from '@napi-rs/canvas'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Util, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PaperLayoutPage } from '../shared/types'

Object.assign(globalThis, { DOMMatrix, ImageData, Path2D })

export interface ExtractedPaperBlock {
  pageNumber: number
  english: string
  x: number
  y: number
  width: number
  height: number
  fontSize: number
  lineHeight: number
  backgroundColor: string
  textColor: string
}

export interface PaperLayoutResult {
  pages: PaperLayoutPage[]
  blocks: ExtractedPaperBlock[]
  text: string
}

interface TextLine {
  text: string
  x: number
  y: number
  width: number
  height: number
  fontSize: number
  fontName: string
  vertical: boolean
}

interface Paragraph {
  lines: TextLine[]
}

const median = (values: number[]): number => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const joinText = (left: string, right: string): string => {
  if (!left) return right
  if (!right) return left
  if (left.endsWith('-') && /^[a-z]/.test(right)) return `${left.slice(0, -1)}${right}`
  if (/^[,.;:!?%)\]}]/.test(right) || /[(\[{/]$/.test(left)) return `${left}${right}`
  return `${left} ${right}`
}

const paragraphText = (lines: TextLine[]): string =>
  lines.reduce((value, line) => joinText(value, line.text), '').replace(/\s+/g, ' ').trim()

const lineLooksLikeHeading = (text: string): boolean => {
  const value = text.replace(/\s+/g, ' ').trim()
  if (!value) return true
  return /^(?:abstract|introduction|background|related work|method(?:ology)?|approach|experiments?|results?|discussion|conclusion|limitations?|acknowledg(?:e)?ments?|references|appendix|supplementary material)$/i.test(value) ||
    /^\d+(?:\.\d+)*\.?\s+[A-Z][^.!?]{0,90}$/u.test(value)
}

const paragraphIsBodyProse = (paragraph: Paragraph): boolean => {
  const text = paragraphText(paragraph.lines)
  if (text.length < 64 || text.split(/\s+/).length < 10) return false
  if (lineLooksLikeHeading(text)) return false
  if (/^(?:table|figure|fig\.|algorithm|listing|equation|theorem|lemma|proof|appendix)\s*[A-Z0-9.:-]/i.test(text)) return false
  if (/^(?:arXiv:|©|copyright|preprint|proceedings of|correspondence to|\*?equal contribution)/i.test(text)) return false
  const letters = (text.match(/[A-Za-z]/g) ?? []).length
  const mathLike = (text.match(/[=<>∑∏√±×÷{}_^|]/g) ?? []).length
  if (letters < 42 || mathLike / Math.max(1, text.length) > 0.08) return false
  const prosePunctuation = (text.match(/[.,;:!?]/g) ?? []).length
  return prosePunctuation > 0
}

const bodyFontFor = (lines: TextLine[]): number => {
  const weighted = new Map<number, number>()
  for (const line of lines) {
    if (line.vertical || line.fontSize < 7 || line.fontSize > 12.8 || line.text.length < 20) continue
    const bucket = Math.round(line.fontSize * 2) / 2
    weighted.set(bucket, (weighted.get(bucket) ?? 0) + Math.min(line.text.length, 160))
  }
  const best = [...weighted.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  return best ?? (median(lines.filter((line) => !line.vertical).map((line) => line.fontSize)) || 9.5)
}

const canFollow = (paragraph: Paragraph, line: TextLine, bodyFont: number): boolean => {
  const first = paragraph.lines[0]
  const previous = paragraph.lines.at(-1)
  if (!first || !previous) return false
  const gap = line.y - previous.y
  if (gap < bodyFont * 0.55 || gap > bodyFont * 1.32) return false
  if (Math.abs(line.fontSize - previous.fontSize) > bodyFont * 0.18) return false
  const sameColumn = Math.abs(line.x - first.x) <= bodyFont * 2.1
  const hangingIndent = first.x > line.x && first.x - line.x <= bodyFont * 2.1
  if (!sameColumn && !hangingIndent) return false
  const previousShort = previous.width < Math.max(first.width, line.width) * 0.72
  const visiblyIndented = line.x - Math.min(first.x, previous.x) > bodyFont * 0.72
  if (paragraph.lines.length > 1 && previousShort && (visiblyIndented || gap > bodyFont * 1.04)) return false
  return true
}

const sampleBackground = (
  data: Uint8ClampedArray,
  canvasWidth: number,
  canvasHeight: number,
  scale: number,
  rect: { x: number; y: number; width: number; height: number }
): string => {
  const points = [
    [rect.x + 1, rect.y + 1],
    [rect.x + rect.width - 1, rect.y + 1],
    [rect.x + 1, rect.y + rect.height - 1],
    [rect.x + rect.width - 1, rect.y + rect.height - 1],
    [rect.x + rect.width / 2, rect.y + rect.height / 2]
  ]
  const colors = new Map<string, number>()
  for (const [rawX, rawY] of points) {
    const x = Math.max(0, Math.min(canvasWidth - 1, Math.round(rawX * scale)))
    const y = Math.max(0, Math.min(canvasHeight - 1, Math.round(rawY * scale)))
    const offset = (y * canvasWidth + x) * 4
    const values = [data[offset], data[offset + 1], data[offset + 2]].map((value) =>
      Math.max(0, Math.min(255, Math.round((value ?? 255) / 8) * 8))
    )
    const key = `#${values.map((value) => value.toString(16).padStart(2, '0')).join('')}`
    colors.set(key, (colors.get(key) ?? 0) + 1)
  }
  return [...colors.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '#ffffff'
}

export const extractPaperLines = async (page: Awaited<ReturnType<Awaited<ReturnType<typeof getDocument>['promise']>['getPage']>>): Promise<TextLine[]> => {
  const viewport = page.getViewport({ scale: 1 })
  const content = await page.getTextContent()
  const lines: TextLine[] = []
  let fragments: Array<TextLine & { right: number }> = []

  const flush = (): void => {
    if (!fragments.length) return
    const sorted = [...fragments].sort((a, b) => a.x - b.x)
    const text = sorted.reduce((value, fragment) => joinText(value, fragment.text), '')
    const x = Math.min(...sorted.map((fragment) => fragment.x))
    const right = Math.max(...sorted.map((fragment) => fragment.right))
    const fontSize = median(sorted.map((fragment) => fragment.fontSize))
    const baseline = median(sorted.map((fragment) => fragment.y + fragment.fontSize * 0.82))
    lines.push({
      text: text.trim(),
      x,
      y: baseline - fontSize * 0.84,
      width: Math.max(1, right - x),
      height: fontSize * 1.18,
      fontSize,
      fontName: sorted[0]?.fontName ?? '',
      vertical: sorted.some((fragment) => fragment.vertical)
    })
    fragments = []
  }

  for (const raw of content.items) {
    if (!('str' in raw) || !Array.isArray(raw.transform)) continue
    const item = raw as typeof raw & { str: string; width: number; height: number; fontName: string; hasEOL?: boolean; transform: number[] }
    const text = item.str.replace(/\s+/g, ' ').trim()
    const transform = Util.transform(viewport.transform, item.transform)
    const fontSize = Math.max(1, Math.hypot(transform[2], transform[3]))
    const vertical = Math.abs(transform[1]) > Math.abs(transform[0]) * 0.7
    const x = transform[4]
    const baseline = transform[5]
    const y = baseline - fontSize * 0.84
    if (fragments.length) {
      const previousBaseline = fragments[0].y + fragments[0].fontSize * 0.82
      if (Math.abs(previousBaseline - baseline) > Math.max(1.6, fontSize * 0.28)) flush()
    }
    if (text) {
      const width = Math.max(item.width || 0, fontSize * Math.max(0.35, text.length * 0.28))
      fragments.push({
        text,
        x,
        y,
        width,
        right: x + width,
        height: Math.max(fontSize, item.height || 0),
        fontSize,
        fontName: item.fontName ?? '',
        vertical
      })
    }
    if (item.hasEOL) flush()
  }
  flush()
  return lines.filter((line) => line.text)
}

export const extractPaperLayout = async (
  pdfPath: string,
  sourceDirectory: string,
  renderScale = 2
): Promise<PaperLayoutResult> => {
  const imageDirectory = join(sourceDirectory, 'paper-pages')
  rmSync(imageDirectory, { recursive: true, force: true })
  mkdirSync(imageDirectory, { recursive: true })
  const task = getDocument({
    data: new Uint8Array(readFileSync(pdfPath)),
    disableFontFace: true,
    useSystemFonts: true
  })
  const pdf = await task.promise
  const pages: PaperLayoutPage[] = []
  const blocks: ExtractedPaperBlock[] = []
  const allText: string[] = []
  let inReferences = false

  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      const rendered = page.getViewport({ scale: renderScale })
      const canvas = createCanvas(Math.ceil(rendered.width), Math.ceil(rendered.height))
      const context = canvas.getContext('2d')
      await page.render({ canvas: canvas as never, canvasContext: context as never, viewport: rendered }).promise
      const fileName = `page-${String(pageNumber).padStart(3, '0')}.png`
      writeFileSync(join(imageDirectory, fileName), canvas.toBuffer('image/png'))
      pages.push({
        pageNumber,
        width: viewport.width,
        height: viewport.height,
        imageAsset: `paper-pages/${fileName}`
      })

      const lines = await extractPaperLines(page)
      allText.push(`[Page ${pageNumber}]\n${lines.map((line) => line.text).join('\n')}`)
      const bodyFont = bodyFontFor(lines)
      const paragraphs: Paragraph[] = []
      let current: Paragraph | null = null
      const flush = (): void => {
        if (current?.lines.length) paragraphs.push(current)
        current = null
      }

      for (const line of lines) {
        if (/^(?:\d+(?:\.\d+)*\.?\s+)?references$/i.test(line.text.trim())) {
          flush()
          inReferences = true
          continue
        }
        const isCandidate = !inReferences &&
          !line.vertical &&
          line.y > Math.max(34, viewport.height * 0.045) &&
          line.y + line.height < viewport.height - Math.max(40, viewport.height * 0.05) &&
          line.fontSize >= bodyFont * 0.92 &&
          line.fontSize <= bodyFont * 1.19 &&
          !lineLooksLikeHeading(line.text)
        if (!isCandidate) {
          flush()
          continue
        }
        if (!current || !canFollow(current, line, bodyFont)) {
          flush()
          current = { lines: [line] }
        } else {
          current.lines.push(line)
        }
      }
      flush()

      const pixelData = context.getImageData(0, 0, canvas.width, canvas.height).data
      for (const paragraph of paragraphs.filter(paragraphIsBodyProse)) {
        const x = Math.max(0, Math.min(...paragraph.lines.map((line) => line.x)) - 0.9)
        const y = Math.max(0, Math.min(...paragraph.lines.map((line) => line.y)) - 0.8)
        const right = Math.min(viewport.width, Math.max(...paragraph.lines.map((line) => line.x + line.width)) + 0.9)
        const bottom = Math.min(viewport.height, Math.max(...paragraph.lines.map((line) => line.y + line.height)) + 0.9)
        const fontSize = median(paragraph.lines.map((line) => line.fontSize))
        const gaps = paragraph.lines.slice(1).map((line, index) => line.y - paragraph.lines[index].y)
        const lineHeight = Math.max(fontSize * 1.08, median(gaps) || fontSize * 1.18)
        const rect = { x, y, width: right - x, height: bottom - y }
        blocks.push({
          pageNumber,
          english: paragraphText(paragraph.lines),
          ...rect,
          fontSize,
          lineHeight,
          backgroundColor: sampleBackground(pixelData, canvas.width, canvas.height, renderScale, rect),
          textColor: '#171a18'
        })
      }
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }

  return { pages, blocks, text: allText.join('\n\n') }
}
