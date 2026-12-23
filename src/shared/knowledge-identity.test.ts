import { describe, expect, it } from 'vitest'
import {
  knowledgeEvidenceContains,
  knowledgeIdentityKeys,
  knowledgeIdentityMatches
} from './knowledge-identity'

describe('knowledge identity', () => {
  it('normalizes width, dash and whitespace differences', () => {
    expect(knowledgeIdentityMatches('Vision Transformer（ViT）', 'Vision Transformer (ViT)')).toBe(true)
    expect(knowledgeIdentityMatches('Block–parallel  Drafter', 'block-parallel drafter')).toBe(true)
  })

  it('treats a trailing acronym as an optional display suffix', () => {
    expect(knowledgeIdentityKeys('Vision Transformer（ViT）')).toContain('vision transformer')
    expect(knowledgeIdentityMatches('Vision Transformer（ViT）', 'Vision Transformer')).toBe(true)
    expect(knowledgeIdentityMatches('Mixture of Experts (MoE)', 'Mixture of Experts')).toBe(true)
    expect(knowledgeIdentityMatches('Attention (mechanism)', 'Attention')).toBe(false)
  })

  it('does not confuse concepts that merely share a broad word', () => {
    expect(knowledgeIdentityMatches('Vision Transformer', 'KV Cache')).toBe(false)
    expect(knowledgeIdentityMatches('Vision Transformer', 'Transformer')).toBe(false)
  })

  it('matches short Latin terms only as complete tokens', () => {
    expect(knowledgeEvidenceContains('AR decoding updates one token at a time.', 'AR')).toBe(true)
    expect(knowledgeEvidenceContains('The architecture uses a decoder.', 'AR')).toBe(false)
    expect(knowledgeEvidenceContains('We study VQA and视觉问答。', 'VQA')).toBe(true)
  })

  it('matches Chinese names and acronym-free title variants in evidence', () => {
    expect(knowledgeEvidenceContains('本文采用推测解码降低延迟。', '推测解码')).toBe(true)
    expect(knowledgeEvidenceContains('We use a Vision Transformer encoder.', 'Vision Transformer（ViT）')).toBe(true)
  })
})
