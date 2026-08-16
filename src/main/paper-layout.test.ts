import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extractPaperLayout } from './paper-layout'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const pdfString = (value: string): string => value
  .replaceAll('\\', '\\\\')
  .replaceAll('(', '\\(')
  .replaceAll(')', '\\)')

const makeLayoutPdf = (): Buffer => {
  const rows = [
    ['/F2', 18, 72, 740, 'A Paper Title That Must Stay in English'],
    ['/F1', 10, 72, 715, 'Alice Author and Bob Author'],
    ['/F2', 12, 72, 680, '1. Introduction'],
    ['/F1', 10, 72, 650, 'This body paragraph explains an efficient decoding method and carefully states its main assumption.'],
    ['/F1', 10, 72, 638, 'It then reports the experimental result under a controlled long-context evaluation setting.'],
    ['/F1', 9, 72, 560, 'Table 1. Comparison of model latency and throughput across several benchmark datasets.'],
    ['/F2', 12, 72, 500, 'References'],
    ['/F1', 10, 72, 475, 'Smith et al. This reference entry must remain entirely in the original language and typography.']
  ] as const
  const stream = rows.map(([font, size, x, y, text]) =>
    `BT ${font} ${size} Tf ${x} ${y} Td (${pdfString(text)}) Tj ET`
  ).join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ]
  let body = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body))
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(body)
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  body += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(body)
}

describe('paper layout extraction', () => {
  it('keeps titles, headings, table text, and references out of translatable body blocks', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-layout-'))
    directories.push(directory)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, makeLayoutPdf())

    const result = await extractPaperLayout(pdfPath, directory)

    expect(result.pages).toEqual([expect.objectContaining({ pageNumber: 1, width: 612, height: 792 })])
    expect(existsSync(join(directory, result.pages[0].imageAsset))).toBe(true)
    expect(result.blocks).toHaveLength(1)
    expect(result.blocks[0].english).toContain('This body paragraph explains')
    expect(result.blocks[0].english).toContain('controlled long-context evaluation setting')
    expect(result.blocks[0].english).not.toContain('Paper Title')
    expect(result.blocks[0].english).not.toContain('Introduction')
    expect(result.blocks[0].english).not.toContain('Table 1')
    expect(result.blocks[0].english).not.toContain('reference entry')
  })
})
