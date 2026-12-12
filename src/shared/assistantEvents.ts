import type { AssistantHint, AssistantHintCreatedEvent } from './types'

const HINT_PREVIEW_LEN = 160

/** serialize the compact assistant:hint-created payload. Pure so preview shape
 * stays pinned by tests and cannot accidentally leak the full markdown body into
 * badge/toast listeners. */
export function assistantHintCreatedPayload(hint: AssistantHint): AssistantHintCreatedEvent {
  const preview = hint.content.replace(/\s+/g, ' ').trim()
  return {
    id: hint.id,
    session_id: hint.session_id,
    campaign: hint.campaign,
    kind: hint.kind,
    created_at: hint.created_at,
    preview: preview.length > HINT_PREVIEW_LEN ? `${preview.slice(0, HINT_PREVIEW_LEN - 1)}…` : preview
  }
}
