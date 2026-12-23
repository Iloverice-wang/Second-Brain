import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { explicitVisualsForPage, extractPaperLayout, lineLooksLikeHeading, lineLooksLikeVisualCaption, paperHeadingFromLine, paragraphLooksLikeTable, popplerPageFileName, refineFigureBoundsFromPixels, refineTableBoundsFromPixels } from './paper-layout'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const pdfString = (value: string): string => value
  .replaceAll('\\', '\\\\')
  .replaceAll('(', '\\(')
  .replaceAll(')', '\\)')

const makeLayoutPdf = (includeReferences = false): Buffer => {
  const rows: Array<readonly [string, number, number, number, string]> = [
    ['/F2', 18, 72, 740, 'A Paper Title That Must Stay in English'],
    ['/F1', 10, 72, 715, 'Alice Author and Bob Author'],
    ['/F2', 12, 72, 680, '1. Introduction'],
    ['/F1', 10, 72, 650, 'This body paragraph explains an efficient decoding method and carefully states its main assumption.'],
    ['/F1', 10, 72, 638, 'It then reports the experimental result under a controlled long-context evaluation setting.'],
    ['/F1', 10, 140, 622, 'L(theta) = E || v_theta(A_t) - u(A_t) ||^2'],
    ['/F1', 10, 72, 606, 'Specifically, given an input video V, the encoder maps it into z = E(V). (4)'],
    ['/F1', 10, 105, 590, 'A value alpha < 1 represents a normal prose condition in this experimental analysis.'],
    ['/F1', 10, 72, 578, 'It must remain a paragraph rather than being mistaken for a displayed mathematical equation.'],
    ['/F1', 9, 72, 550, 'Figure 1. The complete architecture and decoding cycle. Given prompt tokens ABC, the'],
    ['/F1', 9, 112, 536, 'target model produces token D and the scheduler verifies the selected prefix in parallel.'],
    ['/F1', 9, 275, 500, 'TABLE I'],
    ['/F1', 9, 110, 487, 'Comparison of model latency and throughput across several benchmark datasets.'],
    ['/F1', 9, 90, 458, 'Methods Model-redesign-free Training-free Modification-free'],
    ['/F1', 9, 90, 444, 'TinyVLA [16] x - -'],
    ['/F1', 9, 90, 430, 'PD-VLA (ours) check check check'],
    ['/F1', 10, 72, 405, 'Table 3 demonstrates that the proposed model improves navigation success in unseen scenes.'],
    ['/F1', 10, 72, 393, 'The improvement remains consistent when the physical locomotion controller is enabled.']
  ]
  if (includeReferences) {
    rows.push(
      ['/F2', 12, 72, 450, 'R EFERENCES'],
      ['/F1', 10, 72, 425, '[1] Smith et al. This reference entry must remain entirely in the original language and typography.']
    )
  }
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

const makeUncaptionedFigurePdf = (): Buffer => {
  const imageWidth = 12
  const imageHeight = 8
  const colors = ['5a4bd6', 'f276a9', 'b6dfb7', 'ffd9a8']
  const imageHex = Array.from({ length: imageWidth * imageHeight }, (_value, index) =>
    colors[index % colors.length]
  ).join('') + '>'
  const stream = [
    'BT /F2 18 Tf 180 730 Td (A Technical Report) Tj ET',
    'BT /F2 12 Tf 275 650 Td (Abstract) Tj ET',
    'BT /F1 10 Tf 72 620 Td (This abstract introduces a multimodal model and summarizes its visual reasoning capabilities.) Tj ET',
    'BT /F1 10 Tf 72 606 Td (The report evaluates perception, document understanding, localization, and long-video comprehension.) Tj ET',
    'BT /F1 10 Tf 72 592 Td (The overview below compares the model with several strong baselines across representative benchmarks.) Tj ET',
    // A tiny brand mark must not become a reading figure.
    'q 18 0 0 18 72 748 cm /Im1 Do Q',
    // This prominent overview deliberately has no Figure/Fig. caption.
    'q 468 0 0 260 72 80 cm /Im1 Do Q'
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> /XObject << /Im1 7 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    `<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${Buffer.byteLength(imageHex)} >>\nstream\n${imageHex}\nendstream`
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

const makeFragmentedEquationPdf = (): Buffer => {
  const rows: Array<readonly [string, number, number, number, string]> = [
    ['/F1', 10, 72, 690, 'The model pools visual features at two resolutions to obtain compact navigation observations.'],
    ['/F1', 10, 72, 678, 'Specifically, the complete displayed expression is defined as follows:'],
    ['/F1', 10, 72, 660, 'The encoded embeddings z_i = f_img(I_g, I_t) are trained with the navigation objective.'],
    ['/F1', 10, 230, 630, 'V'],
    ['/F1', 7, 239, 634, 'fine/coarse'],
    ['/F1', 10, 276, 630, '= GridPool(V,'],
    ['/F1', 10, 342, 637, '64'],
    ['/F1', 10, 344, 623, 'P'],
    ['/F1', 10, 354, 630, 'or'],
    ['/F1', 10, 366, 637, '4'],
    ['/F1', 10, 365, 623, 'P'],
    ['/F1', 10, 374, 630, '),'],
    ['/F1', 10, 492, 630, '(2)'],
    ['/F1', 10, 72, 590, 'The fine representation is used for recent observations while the coarse representation retains history.'],
    ['/F1', 10, 145, 420, 'B=2048 B=1600 B=1280 B=960 T=50 T=125'],
    ['/F1', 9, 72, 350, 'Figure 5: Visualization of sampling budgets and the corresponding inference time.']
  ]
  const stream = rows.map(([font, size, x, y, text]) =>
    `BT ${font} ${size} Tf ${x} ${y} Td (${pdfString(text)}) Tj ET`
  ).join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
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

const makeTwoColumnPdf = (): Buffer => {
  const rows: Array<readonly [number, number, string]> = [
    [72, 680, '1. Introduction'],
    [72, 650, 'The left column preserves academic prose.'],
    [330, 650, 'The right column preserves every paragraph.'],
    [72, 638, 'Its continuation stays in the left lane.'],
    [330, 638, 'Its continuation stays in the right lane.']
  ]
  const stream = rows.map(([x, y, text]) =>
    `BT /F1 10 Tf ${x} ${y} Td (${pdfString(text)}) Tj ET`
  ).join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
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

const makeUncaptionedCodeExamplePdf = (): Buffer => {
  const rows: Array<readonly [string, number, number, number, string]> = [
    ['/F1', 10, 72, 690, 'Below is the QwenVL HTML format:'],
    ['/F2', 10, 82, 650, 'QwenVL HTML Format'],
    ['/F1', 9, 82, 630, '<html><body>'],
    ['/F1', 9, 82, 614, '<p data-bbox="x1 y1 x2 y2"> content </p>'],
    ['/F1', 9, 82, 598, '<div class="formula"> formula content </div>'],
    ['/F1', 9, 82, 582, '</html></body>'],
    ['/F1', 10, 72, 550, 'This format keeps every document element structured and accessible to the model.']
  ]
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

const makeReferencesAndAppendixPdf = (): Buffer => {
  const pageOne = [
    'BT /F2 14 Tf 72 700 Td (6 Conclusion) Tj ET',
    'BT /F1 10 Tf 72 670 Td (This conclusion reports the final acceleration result and outlines future work.) Tj ET',
    'BT /F2 13 Tf 72 610 Td (References) Tj ET',
    'BT /F1 10 Tf 72 580 Td ([1] First Author. A reference entry that must not be translated.) Tj ET'
  ].join('\n')
  const pageTwo = [
    'BT /F2 13 Tf 72 700 Td (A Implementation Details) Tj ET',
    'BT /F1 10 Tf 72 670 Td (This appendix describes the complete training configuration and generation prompts.) Tj ET',
    'BT /F2 12 Tf 72 620 Td (B Additional Experiments) Tj ET',
    'BT /F1 10 Tf 72 590 Td (The additional evaluation confirms robust performance on high resolution datasets.) Tj ET',
    'BT /F1 9 Tf 72 540 Td (Table 6: Performance on high-resolution datasets.) Tj ET',
    '0.5 w 160 530 m 500 530 l S',
    'BT /F1 9 Tf 180 520 Td (Model Dataset Method Speedup) Tj ET',
    '0.5 w 160 510 m 500 510 l S',
    'BT /F1 9 Tf 180 500 Td (ViSpec HR-Bench Proposed 2.35x) Tj ET',
    '0.5 w 160 480 m 500 480 l S'
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 8 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    `<< /Length ${Buffer.byteLength(pageOne)} >>\nstream\n${pageOne}\nendstream`,
    `<< /Length ${Buffer.byteLength(pageTwo)} >>\nstream\n${pageTwo}\nendstream`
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
  it('separates adjacent two-column figures and recovers a panel that crosses the gutter', () => {
    const width = 612
    const height = 792
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    const paintInk = (left: number, top: number, right: number, bottom: number): void => {
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * width + x) * 4
          pixels[offset] = 24
          pixels[offset + 1] = 24
          pixels[offset + 2] = 24
          pixels[offset + 3] = 255
        }
      }
    }
    paintInk(105, 92, 238, 219)
    // The right-hand figure crosses the nominal column boundary and contains
    // three separated panels that must remain one complete visual.
    paintInk(294, 84, 342, 220)
    paintInk(360, 84, 410, 220)
    paintInk(430, 84, 522, 220)
    const base = {
      pageNumber: 6,
      width: 215,
      fontSize: 9,
      lineHeight: 11,
      backgroundColor: '#fff',
      textColor: '#111'
    }
    const visuals = explicitVisualsForPage(
      { pageNumber: 6, width, height, imageAsset: 'paper-pages/page-006.png' },
      [
        { ...base, kind: 'caption', english: 'Figure 3: Architecture of the vision adaptor module.', x: 81, y: 245, height: 30 },
        { ...base, kind: 'caption', english: 'Figure 4: Comparison of three training procedures.', x: 320, y: 245, width: 221, height: 30 }
      ],
      [],
      pixels,
      width,
      height,
      1
    )
    expect(visuals).toHaveLength(2)
    expect(visuals[0].x).toBeLessThanOrEqual(105)
    expect(visuals[0].x + visuals[0].width).toBeLessThan(270)
    expect(visuals[1].x).toBeLessThanOrEqual(294)
    expect(visuals[1].x + visuals[1].width).toBeGreaterThanOrEqual(522)
  })

  it('retains disconnected panels in a full-width figure while trimming its page whitespace', () => {
    const width = 612
    const height = 792
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    const paintInk = (left: number, top: number, right: number, bottom: number): void => {
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * width + x) * 4
          pixels[offset] = 18
          pixels[offset + 1] = 18
          pixels[offset + 2] = 18
          pixels[offset + 3] = 255
        }
      }
    }
    paintInk(78, 90, 248, 220)
    paintInk(360, 92, 534, 218)
    const refined = refineFigureBoundsFromPixels(
      { width, height },
      { x: 28, y: 36, width: 556, height: 205 },
      width / 2,
      true,
      pixels,
      width,
      height
    )
    expect(refined.x).toBeLessThanOrEqual(78)
    expect(refined.x + refined.width).toBeGreaterThanOrEqual(534)
    expect(refined.y).toBeGreaterThan(70)
    expect(refined.y + refined.height).toBeLessThan(240)
  })

  it('uses the outer table rules to remove whitespace without dropping columns', () => {
    const width = 612
    const height = 792
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    const paintRule = (left: number, right: number, y: number): void => {
      for (let x = left; x < right; x += 1) {
        const offset = (y * width + x) * 4
        pixels[offset] = 20
        pixels[offset + 1] = 20
        pixels[offset + 2] = 20
        pixels[offset + 3] = 255
      }
    }
    paintRule(155, 472, 126)
    paintRule(155, 472, 154)
    paintRule(155, 472, 248)
    const refined = refineTableBoundsFromPixels(
      { width, height },
      { x: 28, y: 102, width: 556, height: 188 },
      pixels,
      width,
      height
    )
    expect(refined.x).toBeLessThanOrEqual(155)
    expect(refined.x).toBeGreaterThan(120)
    expect(refined.x + refined.width).toBeGreaterThanOrEqual(472)
    expect(refined.x + refined.width).toBeLessThan(510)
    expect(refined.y).toBe(102)
    expect(refined.y + refined.height).toBe(290)
    for (const [x, laneWidth] of [[28, 266], [318, 266]]) {
      const full = refineTableBoundsFromPixels(
        { width, height }, { x, y: 102, width: laneWidth, height: 188 }, pixels, width, height
      )
      expect(full.x).toBeLessThanOrEqual(155)
      expect(full.x + full.width).toBeGreaterThanOrEqual(472)
    }
    // Parallel tables with whitespace between their rules must stay separate.
    for (let y = 100; y < 290; y++) pixels.fill(255, (y * width + 300) * 4, (y * width + 312) * 4)
    const single = refineTableBoundsFromPixels(
      { width, height }, { x: 28, y: 102, width: 266, height: 188 }, pixels, width, height
    )
    expect(single.x + single.width).toBeLessThan(312)
  })

  it('keeps a bordered multimodal example panel whole when its caption is inside the panel', () => {
    const width = 612
    const height = 792
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    const paint = (x: number, y: number): void => {
      const offset = (y * width + x) * 4
      pixels[offset] = 12
      pixels[offset + 1] = 18
      pixels[offset + 2] = 145
      pixels[offset + 3] = 255
    }
    for (let y = 72; y <= 281; y += 1) for (const x of [72, 73, 294, 295]) paint(x, y)
    for (let x = 72; x <= 295; x += 1) for (const y of [72, 73, 280, 281]) paint(x, y)
    const base = {
      pageNumber: 4,
      width: 190,
      fontSize: 9,
      lineHeight: 11,
      backgroundColor: '#fff',
      textColor: '#111'
    }
    const caption = {
      ...base,
      kind: 'caption' as const,
      english: 'Figure 3. Example 1',
      x: 98,
      y: 162,
      width: 76,
      height: 12
    }
    const promptInsidePanel = {
      ...base,
      kind: 'paragraph' as const,
      english: 'Input prompt: A curious user asks for a detailed description. Output generation: The image shows vegetables on a plate.',
      x: 87,
      y: 80,
      width: 193,
      height: 190
    }
    const [visual] = explicitVisualsForPage(
      { pageNumber: 4, width, height, imageAsset: 'paper-pages/page-004.png' },
      [caption, promptInsidePanel],
      [],
      pixels,
      width,
      height,
      1
    )
    expect(visual.embeddedText).toBe(true)
    expect(visual.disableAutoTrim).toBe(true)
    expect(visual.x).toBeLessThanOrEqual(72)
    expect(visual.y).toBeLessThanOrEqual(72)
    expect(visual.x + visual.width).toBeGreaterThan(295)
    expect(visual.y + visual.height).toBeGreaterThan(281)
  })

  it('keeps the complete Qwen-style configuration table above a bottom caption', () => {
    const width = 595
    const height = 842
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    const paintInk = (left: number, top: number, right: number, bottom: number): void => {
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const offset = (y * width + x) * 4
          pixels[offset] = 25
          pixels[offset + 1] = 25
          pixels[offset + 2] = 25
        }
      }
    }
    paintInk(70, 152, 525, 428)
    const base = {
      pageNumber: 4,
      width: 455,
      fontSize: 9,
      lineHeight: 11,
      backgroundColor: '#fff',
      textColor: '#111'
    }
    const visuals = explicitVisualsForPage(
      { pageNumber: 4, width, height, imageAsset: 'paper-pages/page-004.png' },
      [
        { ...base, kind: 'paragraph', english: 'In Table 1, the architecture and configuration of Qwen2.5-VL are detailed.', x: 70, y: 133, height: 14 },
        { ...base, kind: 'paragraph', english: '112 Full Attention Block Indexes {7, 15, 23, 31} {7, 15, 23, 31} {7, 15, 23, 31}', x: 105, y: 246, width: 375, height: 24 },
        { ...base, kind: 'caption', english: 'Table 1: Configuration of Qwen2.5-VL.', x: 211, y: 432, width: 173, height: 14 },
        { ...base, kind: 'paragraph', english: 'The vision encoder plays a pivotal role in multimodal large language models.', x: 70, y: 482, height: 70 }
      ],
      [{ text: '2.1.1 Fast and Efficient Vision Encoder', level: 3, x: 70, y: 463, width: 182, height: 12, sourceOrder: 77 }],
      pixels,
      width,
      height,
      1
    )
    expect(visuals).toHaveLength(1)
    expect(visuals[0].y).toBeLessThan(155)
    expect(visuals[0].y + visuals[0].height).toBeGreaterThan(428)
  })

  it('matches Poppler page numbering for short and multi-page papers', () => {
    expect(popplerPageFileName('/tmp/page', 1, 9)).toBe('/tmp/page-1.png')
    expect(popplerPageFileName('/tmp/page', 1, 14)).toBe('/tmp/page-01.png')
    expect(popplerPageFileName('/tmp/page', 14, 14)).toBe('/tmp/page-14.png')
  })

  it('does not treat a numbered sentence fragment with a comma as a section heading', () => {
    expect(lineLooksLikeHeading('2. For a VLA model with a chunk size of m, the response')).toBe(false)
    expect(lineLooksLikeHeading('3.1. Semi-Autoregressive Generation')).toBe(true)
    expect(lineLooksLikeHeading('4.2. System2: Vision-Language Model based Planning via Pixel Grounding')).toBe(true)
    expect(lineLooksLikeHeading('A. Experiments Setup')).toBe(true)
  })

  it('recognizes a multi-level subsection even when the PDF flattens its font metadata', () => {
    expect(paperHeadingFromLine({
      text: '4.2.2 Action Space and Kinematics',
      x: 70,
      y: 250,
      width: 210,
      height: 11,
      fontSize: 10,
      fontName: '/F1',
      vertical: false
    }, 10, 612)).toMatchObject({ text: '4.2.2 Action Space and Kinematics', level: 3 })
  })

  it('does not promote numbered author affiliations to paper section headings', () => {
    expect(paperHeadingFromLine({
      text: '1 Peking University',
      x: 268,
      y: 192,
      width: 76,
      height: 12,
      fontSize: 10,
      fontName: '/F2',
      vertical: false,
      sourceOrder: 3
    }, 9, 612)).toBeNull()
    expect(paperHeadingFromLine({
      text: '2 Huawei Noah’s Ark Lab',
      x: 255,
      y: 203,
      width: 102,
      height: 12,
      fontSize: 10,
      fontName: '/F2',
      vertical: false,
      sourceOrder: 4
    }, 9, 612)).toBeNull()
  })

  it('does not promote metric-heavy Qwen benchmark rows to section headings', () => {
    expect(paperHeadingFromLine({
      text: '70.1 Chen et al. (2024d) 68.3 69.1 70.1 64.5 70.2 58.6 53.1',
      x: 195,
      y: 243,
      width: 312,
      height: 8,
      fontSize: 7.4,
      fontName: '/F2',
      vertical: false
    }, 9.5, 595)).toBeNull()
    expect(paperHeadingFromLine({
      text: '73.3 64.4 71.1',
      x: 261,
      y: 124,
      width: 131,
      height: 10,
      fontSize: 9,
      fontName: '/F2',
      vertical: false
    }, 9.5, 595)).toBeNull()
    expect(paperHeadingFromLine({
      text: '3.5 Sonnet, particularly in document and diagram understanding, while maintaining strong performance',
      x: 72,
      y: 520,
      width: 460,
      height: 10,
      fontSize: 9.5,
      fontName: '/F1',
      vertical: false
    }, 9.5, 595)).toBeNull()
    expect(paperHeadingFromLine({
      text: 'LLM. This method not only reduces computational costs but also provides a flexible way to dynamically',
      x: 72,
      y: 135,
      width: 470,
      height: 10,
      fontSize: 9.5,
      fontName: '/F1',
      vertical: false
    }, 9.5, 595)).toBeNull()
  })

  it('keeps long Qwen benchmark tables intact across task-group and model-header rows', () => {
    const width = 595
    const height = 842
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    for (let y = 90; y < 440; y += 1) {
      for (let x = 80; x < 515; x += 1) {
        const offset = (y * width + x) * 4
        pixels[offset] = 35
        pixels[offset + 1] = 35
        pixels[offset + 2] = 35
      }
    }
    const base = {
      pageNumber: 13,
      width: 430,
      fontSize: 9,
      lineHeight: 11,
      backgroundColor: '#fff',
      textColor: '#111'
    }
    const visuals = explicitVisualsForPage(
      { pageNumber: 13, width, height, imageAsset: 'paper-pages/page-013.png' },
      [
        { ...base, kind: 'caption', english: 'Table 5: Performance of Qwen2.5-VL and other models on OCR benchmarks.', x: 90, y: 70, height: 14 },
        { ...base, kind: 'paragraph', english: 'Claude-3.5 Sonnet Gemini 1.5 Pro GPT 4o InternVL2.5 78B Qwen2.5-VL 72B Qwen2.5-VL 7B', x: 80, y: 95, height: 12 },
        { ...base, kind: 'paragraph', english: 'OCR-related Understanding Tasks', x: 210, y: 200, height: 12 },
        { ...base, kind: 'paragraph', english: 'OmniDocBench edit en/zh 0.330/0.381 0.230/0.281 0.265/0.435 0.275/0.324', x: 80, y: 260, height: 12 },
        { ...base, kind: 'paragraph', english: 'OCR-related Comprehensive Tasks', x: 205, y: 360, height: 12 },
        { ...base, kind: 'paragraph', english: 'Understanding spatial relationships is crucial for developing models that interact with the world.', x: 72, y: 470, height: 44 }
      ],
      [{ text: '3.3.3 Spatial Understanding', level: 3, x: 72, y: 452, width: 170, height: 14, sourceOrder: 50 }],
      pixels,
      width,
      height,
      1
    )
    expect(visuals).toHaveLength(1)
    expect(visuals[0].y + visuals[0].height).toBeGreaterThan(440)
  })

  it('keeps a full top-captioned table when interior rows resemble equations', () => {
    const width = 612
    const height = 792
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    for (let y = 124; y < 456; y += 1) {
      for (let x = 108; x < 505; x += 1) {
        const offset = (y * width + x) * 4
        pixels[offset] = 28
        pixels[offset + 1] = 28
        pixels[offset + 2] = 28
      }
    }
    const base = {
      pageNumber: 8,
      width: 398,
      fontSize: 9,
      lineHeight: 11,
      backgroundColor: '#fff',
      textColor: '#111'
    }
    const visuals = explicitVisualsForPage(
      { pageNumber: 8, width, height, imageAsset: 'paper-pages/page-008.png' },
      [
        { ...base, kind: 'caption', english: 'Table 1: Speedup ratios and average acceptance lengths for different methods.', x: 107, y: 76, height: 46 },
        { ...base, kind: 'paragraph', english: 'SQA MM-Vet TextVQA MME COCO Caps VizWiz GQA SEED-Bench Avg.', x: 191, y: 124, width: 303, height: 10 },
        { ...base, kind: 'equation', english: 'Temperature=0', x: 287, y: 151, width: 44, height: 10 },
        { ...base, kind: 'equation', english: 'Temperature=1', x: 287, y: 297, width: 44, height: 10 },
        { ...base, kind: 'paragraph', english: 'The table reports the average acceptance length and speedup ratios calculated for every method under two temperature settings.', x: 107, y: 476, width: 398, height: 35 }
      ],
      [],
      pixels,
      width,
      height,
      1
    )
    expect(visuals).toHaveLength(1)
    expect(visuals[0].kind).toBe('table')
    expect(visuals[0].embeddedText).toBe(true)
    expect(visuals[0].y).toBeLessThanOrEqual(124)
    expect(visuals[0].y + visuals[0].height).toBeGreaterThan(455)
    expect(visuals[0].y + visuals[0].height).toBeLessThan(476)
  })

  it('keeps the full Qwen pre-training table above its bottom caption', () => {
    const width = 595
    const height = 842
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255)
    for (let y = 150; y < 273; y += 1) {
      for (let x = 95; x < 505; x += 1) {
        const offset = (y * width + x) * 4
        pixels[offset] = 30
        pixels[offset + 1] = 30
        pixels[offset + 2] = 30
      }
    }
    const base = {
      pageNumber: 8,
      width: 430,
      fontSize: 9,
      lineHeight: 11,
      backgroundColor: '#fff',
      textColor: '#111'
    }
    const visuals = explicitVisualsForPage(
      { pageNumber: 8, width, height, imageAsset: 'paper-pages/page-008.png' },
      [
        { ...base, kind: 'paragraph', english: 'Such reasoning content prevents the model from overfitting to the ground-truth operations.', x: 70, y: 90, height: 49 },
        { ...base, kind: 'paragraph', english: 'Interleaved Data VQA, Video Grounding, Agent', x: 187, y: 187, width: 220, height: 32 },
        { ...base, kind: 'caption', english: 'Table 2: Training data volume and composition across different stages.', x: 142, y: 274, width: 311, height: 14 },
        { ...base, kind: 'paragraph', english: 'We trained a Vision Transformer from scratch using DataComp and in-house datasets.', x: 70, y: 324, height: 57 }
      ],
      [{ text: '2.2.2 Training Recipe', level: 3, x: 70, y: 305, width: 103, height: 12, sourceOrder: 33 }],
      pixels,
      width,
      height,
      1
    )
    expect(visuals).toHaveLength(1)
    expect(visuals[0].y).toBeLessThan(155)
    expect(visuals[0].y + visuals[0].height).toBeGreaterThan(270)
  })

  it('distinguishes visual captions from prose that merely refers to a table', () => {
    expect(lineLooksLikeVisualCaption('TABLE I')).toBe(true)
    expect(lineLooksLikeVisualCaption('FIGURE 2')).toBe(true)
    expect(lineLooksLikeVisualCaption('Table 3. Evaluation Metrics on VLN-PE.')).toBe(true)
    expect(lineLooksLikeVisualCaption('Figure 6: System 1 evaluation metrics on navigation.')).toBe(true)
    expect(lineLooksLikeVisualCaption('Table 3 demonstrates results on VLN-PE with a physical controller.')).toBe(false)
    expect(lineLooksLikeVisualCaption('Table 4, we selected several representative benchmarks to assess the model capabilities.')).toBe(false)
    expect(lineLooksLikeVisualCaption('Figure 8 shows the qualitative result in unseen scenes.')).toBe(false)
    expect(lineLooksLikeVisualCaption('Table 1 and Figure 1 present a comprehensive evaluation of ViSpec across multiple tasks.')).toBe(false)
    expect(lineLooksLikeVisualCaption('Figure 10. Thanks to the dual-system design, the robot reacts in real time.')).toBe(false)
    expect(lineLooksLikeVisualCaption('Fig. 1: In this work, we investigate beyond-the-view navigation.')).toBe(true)
  })

  it('does not drop citation-heavy related-work prose as if it were a table', () => {
    const rows = [
      'VLM-Driven Memory with VLAs. To enhance memory in VLA models, recent methods often combine',
      'a high-level VLM-based memory module with a low-level VLA controller [19, 20, 21, 50].',
      'Representative examples include MemER [19], which retrieves task-relevant keyframes to guide',
      'a VLA policy; MEM [20] combines short-term video memory with long-term language memory;',
      'and Mem-0 [21] uses a VLM planner to generate subtasks for a diffusion-based executor.'
    ]
    expect(paragraphLooksLikeTable({
      kind: 'paragraph',
      lines: rows.map((text, index) => ({
        text,
        x: 72,
        y: 120 + index * 12,
        width: 460,
        height: 11,
        fontSize: 10,
        fontName: index === 0 ? '/F2' : '/F1',
        vertical: false
      }))
    })).toBe(false)
  })

  it('keeps a citation-heavy paragraph continued at the top of a PDF page', () => {
    const rows = [
      'modeling and the integration of heterogeneous data for joint',
      'use. Initial efforts adopt imitation learning (IL) [85, 93, 66]',
      'or reinforcement learning (RL) [106, 97] to learn general',
      'navigation skills in simulation environments or limited diverse',
      'real-world environments. However, due to the limited rendering',
      'quality and diversity of simulators, these approaches often',
      'encounter the sim-to-real gap and suffer from poor generalization',
      'across diverse navigation tasks [27, 5, 40].'
    ]
    expect(paragraphLooksLikeTable({
      kind: 'paragraph',
      lines: rows.map((text, index) => ({
        text,
        x: 49,
        y: 57 + index * 12,
        width: 251,
        height: 11,
        fontSize: 10,
        fontName: '/F1',
        vertical: false
      }))
    })).toBe(false)
  })

  it('keeps titles, headings, and table text out of translatable body blocks', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-layout-'))
    directories.push(directory)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, makeLayoutPdf(false))

    const result = await extractPaperLayout(pdfPath, directory)

    expect(result.pages).toEqual([expect.objectContaining({ pageNumber: 1, width: 612, height: 792 })])
    expect(result.pages[0].headings).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: '1. Introduction', level: 2 })
    ]))
    expect(result.pages[0].coverage?.ratio).toBe(1)
    expect(existsSync(join(directory, result.pages[0].imageAsset))).toBe(true)
    expect(result.blocks.filter((block) => block.kind === 'equation')).toHaveLength(1)
    expect(result.blocks[0]).toMatchObject({ kind: 'paragraph' })
    expect(result.blocks[0].english).toContain('This body paragraph explains')
    expect(result.blocks[0].english).toContain('controlled long-context evaluation setting')
    expect(result.blocks[0].english).not.toContain('L(theta) = E')
    expect(result.blocks[1]).toMatchObject({ kind: 'equation' })
    expect(result.blocks[1].english).toContain('L(theta) = E')
    const symbolicProse = result.blocks.find((block) => block.english.includes('alpha < 1 represents a normal prose condition'))
    expect(symbolicProse).toMatchObject({ kind: 'paragraph' })
    const mixedProseAndEquation = result.blocks.find((block) => block.english.includes('given an input video V'))
    expect(mixedProseAndEquation).toMatchObject({ kind: 'paragraph' })
    const caption = result.blocks.find((block) => block.kind === 'caption')
    expect(caption?.english).toContain('Figure 1. The complete architecture and decoding cycle')
    expect(caption?.english).toContain('scheduler verifies the selected prefix in parallel')
    const tableCaption = result.blocks.find((block) => block.kind === 'caption' && block.english.startsWith('TABLE I'))
    expect(tableCaption?.english).toContain('Comparison of model latency and throughput')
    expect(result.blocks.every((block) => !block.english.includes('TinyVLA [16]'))).toBe(true)
    expect(result.blocks.every((block) => !block.english.includes('PD-VLA (ours)'))).toBe(true)
    const tableReferenceProse = result.blocks.find((block) => block.english.startsWith('Table 3 demonstrates'))
    expect(tableReferenceProse).toMatchObject({ kind: 'paragraph' })
    expect(tableReferenceProse?.english).toContain('physical locomotion controller')
    expect(result.blocks[0].english).not.toContain('Paper Title')
    expect(result.blocks[0].english).not.toContain('Introduction')
    expect(result.blocks[0].english).not.toContain('Table 1')
  })

  it('keeps a prominent embedded figure even when the first-page overview has no caption', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-uncaptioned-figure-'))
    directories.push(directory)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, makeUncaptionedFigurePdf())

    const result = await extractPaperLayout(pdfPath, directory)
    const visuals = result.pages[0].visuals ?? []

    expect(visuals).toHaveLength(1)
    expect(visuals[0]).toMatchObject({
      kind: 'figure',
      hideCaption: true,
      disableAutoTrim: true
    })
    expect(visuals[0].label).toContain('未编号图')
    expect(visuals[0].x).toBeCloseTo(72, 1)
    expect(visuals[0].y).toBeCloseTo(452, 1)
    expect(visuals[0].width).toBeCloseTo(468, 1)
    expect(visuals[0].height).toBeCloseTo(260, 1)
  })

  it('preserves an uncaptioned boxed code example as one original visual', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-code-example-'))
    directories.push(directory)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, makeUncaptionedCodeExamplePdf())

    const result = await extractPaperLayout(pdfPath, directory)
    const codeVisual = result.pages[0].visuals?.find((visual) => visual.kind === 'algorithm')

    expect(codeVisual).toMatchObject({
      label: 'QwenVL HTML Format',
      hideCaption: true,
      disableAutoTrim: true
    })
    expect(result.blocks.every((block) => !block.english.includes('<html><body>'))).toBe(true)
    expect(result.blocks.some((block) => block.english.includes('keeps every document element structured'))).toBe(true)
  })

  it('keeps equal-baseline text in separate PDF columns and covers both paragraphs', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-columns-'))
    directories.push(directory)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, makeTwoColumnPdf())

    const result = await extractPaperLayout(pdfPath, directory)

    expect(result.blocks.some((block) => block.english.includes('left column preserves'))).toBe(true)
    expect(result.blocks.some((block) => block.english.includes('right column preserves'))).toBe(true)
    expect(result.blocks.every((block) => !/left column preserves.*right column preserves/u.test(block.english))).toBe(true)
    expect(result.pages[0].coverage?.ratio).toBe(1)
  })

  it('reassembles stacked fractions and excludes numeric labels inside a nearby figure', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-equation-fragments-'))
    directories.push(directory)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, makeFragmentedEquationPdf())

    const result = await extractPaperLayout(pdfPath, directory)
    const equation = result.blocks.find((block) => block.kind === 'equation')

    expect(equation?.english).toContain('V fine/coarse')
    expect(equation?.english).toContain('64')
    expect(equation?.english).toContain('P')
    expect(equation?.english).toContain('(2)')
    expect(result.blocks.every((block) => !block.english.includes('B=2048'))).toBe(true)
  })

  it('keeps content above a same-page references heading', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-references-'))
    directories.push(directory)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, makeLayoutPdf(true))

    const result = await extractPaperLayout(pdfPath, directory)

    expect(result.pages).toHaveLength(1)
    expect(result.text).toContain('R EFERENCES')
    expect(result.blocks.some((block) => block.english.includes('This body paragraph explains'))).toBe(true)
    expect(result.blocks.every((block) => !block.english.includes('reference entry'))).toBe(true)
  })

  it('resumes extraction when an appendix follows the reference section', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zhiji-paper-appendix-'))
    directories.push(directory)
    const pdfPath = join(directory, 'paper.pdf')
    writeFileSync(pdfPath, makeReferencesAndAppendixPdf())

    const result = await extractPaperLayout(pdfPath, directory)
    expect(result.blocks.some((block) => block.english.includes('final acceleration result'))).toBe(true)
    expect(result.blocks.every((block) => !block.english.includes('reference entry'))).toBe(true)
    expect(result.blocks.some((block) => block.english.includes('complete training configuration'))).toBe(true)
    expect(result.blocks.some((block) => block.english.includes('additional evaluation confirms'))).toBe(true)
    const appendixTable = result.blocks.find((block) => block.kind === 'caption' && block.english.startsWith('Table 6'))
    expect(appendixTable?.english).toBe('Table 6: Performance on high-resolution datasets.')
    expect(result.pages[1].headings).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'A Implementation Details' }),
      expect.objectContaining({ text: 'B Additional Experiments' })
    ]))
  })
})
