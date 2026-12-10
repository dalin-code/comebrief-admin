import type { ContentType, QueueItem } from './publishQueue'

export type ImportDraft = { id: string; type: ContentType; title: string; body: string; updated_at?: string }
const storageKey = 'comebrief-import-drafts-v1'

export function readImportDrafts(): ImportDraft[] {
  const stored = localStorage.getItem(storageKey)
  return stored ? JSON.parse(stored) : []
}

export function saveImportDraft(draft: ImportDraft) {
  const others = readImportDrafts().filter(item => item.id !== draft.id)
  localStorage.setItem(storageKey, JSON.stringify([draft, ...others]))
}

export function removeVerifiedLocalDraft(draft: ImportDraft) {
  const remaining = readImportDrafts().filter(item => !(
    item.id === draft.id && item.type === draft.type && item.title === draft.title && item.body === draft.body
  ))
  if (remaining.length) localStorage.setItem(storageKey, JSON.stringify(remaining))
  else localStorage.removeItem(storageKey)
}

export type ImportDraftSummary = Pick<ImportDraft, 'id' | 'type' | 'title' | 'updated_at'>

export function importDraftRow(draft: ImportDraftSummary): QueueItem {
  return { id: draft.id, type: draft.type, title: draft.title, updated_at: draft.updated_at, status: 'draft', published_at: null, scheduled_at: null }
}
