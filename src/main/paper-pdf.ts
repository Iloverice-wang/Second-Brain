import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PaperReadingBlock, PaperReadingData } from '../shared/types'

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')

const citationHtml = (value: string): string => {
  const pattern = /(\[(?:\d+[a-z]?(?:\s*[,;–—-]\s*\d+[a-z]?)*|[^\]]*?\b(?:19|20)\d{2}[a-z]?)\]|\((?:[^()]|\([^()]*\)){0,90}\b(?:19|20)\d{2}[a-z]?(?:[^()]|\([^()]*\)){0,40}\)|https?:\/\/\S+|doi:\s*\S+)/giu
  let cursor = 0
  let html = ''
  for (const match of value.matchAll(pattern)) {
    const index = match.index ?? 0
    html += escapeHtml(value.slice(cursor, index))
    html += `<span class="citation">${escapeHtml(match[0])}</span>`
    cursor = index + match[0].length
  }
  return html + escapeHtml(value.slice(cursor))
}

const overlayHtml = (block: PaperReadingBlock): string => {
  const lineRatio = Math.max(1.05, Math.min(1.55, block.lineHeight / Math.max(1, block.fontSize)))
  return `<div class="translation" data-fit style="
    left:${block.x.toFixed(3)}pt;
    top:${block.y.toFixed(3)}pt;
    width:${block.width.toFixed(3)}pt;
    height:${block.height.toFixed(3)}pt;
    font-size:${block.fontSize.toFixed(3)}pt;
    line-height:${lineRatio.toFixed(3)};
    color:${escapeHtml(block.textColor)};
    background:${escapeHtml(block.backgroundColor)};
  ">${citationHtml(block.chinese ?? '')}</div>`
}

export const translatedPaperHtml = (reading: PaperReadingData, sourceDirectory: string): string => {
  const firstPage = reading.pages[0]
  if (!firstPage) throw new Error('论文版面尚未准备好')
  const blocksByPage = new Map<number, PaperReadingBlock[]>()
  for (const block of reading.blocks.filter((entry) => entry.status === 'ready' && entry.chinese)) {
    const pageBlocks = blocksByPage.get(block.pageNumber) ?? []
    pageBlocks.push(block)
    blocksByPage.set(block.pageNumber, pageBlocks)
  }
  const pages = reading.pages.map((page) => {
    const imagePath = join(sourceDirectory, page.imageAsset)
    if (!existsSync(imagePath)) throw new Error(`缺少论文第 ${page.pageNumber} 页图像`)
    return `<section class="page" style="width:${page.width.toFixed(3)}pt;height:${page.height.toFixed(3)}pt">
      <img class="original-page" src="${pathToFileURL(imagePath).href}" alt="">
      ${(blocksByPage.get(page.pageNumber) ?? []).map(overlayHtml).join('\n')}
    </section>`
  }).join('\n')
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <style>
    @page { size: ${firstPage.width.toFixed(3)}pt ${firstPage.height.toFixed(3)}pt; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: white; }
    .page {
      position: relative;
      overflow: hidden;
      break-after: page;
      page-break-after: always;
      background: white;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .page:last-child { break-after: auto; page-break-after: auto; }
    .original-page { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
    .translation {
      position: absolute;
      z-index: 2;
      overflow: hidden;
      padding: 0.25pt 0.4pt;
      font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif;
      font-weight: 400;
      letter-spacing: 0;
      text-align: justify;
      text-justify: inter-ideograph;
      overflow-wrap: anywhere;
      white-space: normal;
      -webkit-font-smoothing: antialiased;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .citation { color: #245da8; white-space: normal; }
  </style>
</head>
<body>
${pages}
<script>
  (async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.complete
      ? Promise.resolve()
      : new Promise((resolve) => { image.addEventListener('load', resolve, { once: true }); image.addEventListener('error', resolve, { once: true }); })
    ));
    for (const node of document.querySelectorAll('[data-fit]')) {
      const initial = Number.parseFloat(getComputedStyle(node).fontSize);
      let size = initial;
      while ((node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1) && size > initial * 0.68) {
        size -= 0.18;
        node.style.fontSize = size + 'px';
      }
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    window.__ZHJI_PDF_READY__ = true;
  })();
</script>
</body>
</html>`
}

export const generateTranslatedPaperPdf = async (
  reading: PaperReadingData,
  sourceDirectory: string
): Promise<string> => {
  const htmlPath = join(sourceDirectory, 'translated.html')
  const pdfPath = join(sourceDirectory, 'translated.pdf')
  writeFileSync(htmlPath, translatedPaperHtml(reading, sourceDirectory), 'utf8')
  const { BrowserWindow } = await import('electron')
  const window = new BrowserWindow({
    show: false,
    backgroundColor: '#ffffff',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true
    }
  })
  try {
    await window.loadFile(htmlPath)
    await window.webContents.executeJavaScript(`new Promise((resolve) => {
      const started = Date.now();
      const check = () => window.__ZHJI_PDF_READY__ || Date.now() - started > 20000
        ? resolve(true)
        : setTimeout(check, 40);
      check();
    })`)
    const bytes = await window.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      margins: { top: 0, bottom: 0, left: 0, right: 0 }
    })
    writeFileSync(pdfPath, bytes)
    return pdfPath
  } finally {
    if (!window.isDestroyed()) window.destroy()
  }
}
