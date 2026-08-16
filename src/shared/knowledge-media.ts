export interface KnowledgeImageCrop {
  x: number
  y: number
  width: number
  height: number
  pageWidth: number
  pageHeight: number
}

export interface ParsedKnowledgeImage {
  assetUrl: string
  crop: KnowledgeImageCrop | null
}

export const knowledgeImageUrl = (assetUrl: string, crop?: KnowledgeImageCrop): string => {
  if (!crop) return assetUrl
  return `${assetUrl}#crop=${[crop.x, crop.y, crop.width, crop.height, crop.pageWidth, crop.pageHeight]
    .map((value) => Math.round(value * 100) / 100)
    .join(',')}`
}

export const parseKnowledgeImageUrl = (value: string): ParsedKnowledgeImage => {
  const [assetUrl, fragment = ''] = value.split('#', 2)
  const match = fragment.match(/^crop=([\d.,-]+)$/)
  if (!match) return { assetUrl, crop: null }
  const values = match[1].split(',').map(Number)
  if (values.length !== 6 || values.some((entry) => !Number.isFinite(entry))) {
    return { assetUrl, crop: null }
  }
  const [x, y, width, height, pageWidth, pageHeight] = values
  if (width <= 0 || height <= 0 || pageWidth <= 0 || pageHeight <= 0) {
    return { assetUrl, crop: null }
  }
  return { assetUrl, crop: { x, y, width, height, pageWidth, pageHeight } }
}
