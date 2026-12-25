import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { toKnowledgeMarkdown } from '../../../shared/knowledge-body'
import { parseKnowledgeImageUrl } from '../../../shared/knowledge-media'
import { sourceAssetTransport } from '../asset-transport'

interface Props {
  body: string
  compact?: boolean
}

function KnowledgeImage({ src = '', alt = '', title }: { src?: string; alt?: string; title?: string }) {
  const { assetUrl, crop } = parseKnowledgeImageUrl(src)
  if (!crop) {
    return (
      <figure className="knowledge-figure">
        <img src={sourceAssetTransport(assetUrl)} alt={alt} title={title} loading="lazy" />
        {alt ? <figcaption>{alt}</figcaption> : null}
      </figure>
    )
  }
  return (
    <figure className="knowledge-figure cropped">
      <div className="knowledge-figure-crop" style={{ aspectRatio: `${crop.width} / ${crop.height}` }}>
        <img
          src={sourceAssetTransport(assetUrl)}
          alt={alt}
          title={title}
          loading="lazy"
          style={{
            width: `${(crop.pageWidth / crop.width) * 100}%`,
            left: `${(-crop.x / crop.width) * 100}%`,
            top: `${(-crop.y / crop.height) * 100}%`
          }}
        />
      </div>
      {alt ? <figcaption>{alt}</figcaption> : null}
    </figure>
  )
}

export function KnowledgeBodyView({ body, compact = false }: Props) {
  return (
    <div className={`knowledge-markdown${compact ? ' compact' : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        urlTransform={(url) => url.startsWith('zhiji-asset:') ? url : defaultUrlTransform(url)}
        components={{
          img: ({ src, alt, title }) => <KnowledgeImage src={src} alt={alt} title={title} />,
          a: ({ children, ...props }) => <a {...props} target="_blank" rel="noreferrer">{children}</a>
        }}
      >
        {toKnowledgeMarkdown(body)}
      </ReactMarkdown>
    </div>
  )
}
