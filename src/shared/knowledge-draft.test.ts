import { describe, expect, it } from 'vitest'
import type { KnowledgeCardDraft } from './types'
import { renameKnowledgeDraft } from './knowledge-draft'

const draft: KnowledgeCardDraft = {
  title: 'Vision Transformer（ViT）',
  aliases: ['Vision Transformer', 'ViT'],
  body: '正文',
  relationTitles: [],
  sourceId: 'source',
  anchor: null,
  suggestedExistingCardId: 'existing-vit',
  suggestedExistingCardTitle: 'Vision Transformer',
  confidence: 0.9
}

describe('renameKnowledgeDraft', () => {
  it('preserves a valid suggestion for formatting-only identity changes', () => {
    const renamed = renameKnowledgeDraft(draft, 'Vision Transformer (ViT)')
    expect(renamed.suggestedExistingCardId).toBe('existing-vit')
    expect(renamed.aliases).toEqual(draft.aliases)
  })

  it('clears a stale merge suggestion after a substantive rename', () => {
    const renamed = renameKnowledgeDraft(draft, 'Swin Transformer')
    expect(renamed.suggestedExistingCardId).toBeNull()
    expect(renamed.aliases).toEqual([])
    expect(renamed.suggestedExistingCardTitle).toBeNull()
  })
})
