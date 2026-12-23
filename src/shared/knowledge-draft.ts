import type { KnowledgeCardDraft } from './types'
import { knowledgeIdentityMatches } from './knowledge-identity'

export const renameKnowledgeDraft = (
  draft: KnowledgeCardDraft,
  title: string
): KnowledgeCardDraft => {
  if (knowledgeIdentityMatches(draft.title, title)) return { ...draft, title }
  return {
    ...draft,
    title,
    aliases: [],
    suggestedExistingCardId: null,
    suggestedExistingCardTitle: null
  }
}
