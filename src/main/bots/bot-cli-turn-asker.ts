import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotActingTurn } from './bot-request-asker'

export function agentTypedCliTurn(window: readonly AgentJournalRenderItem[]): BotActingTurn | null {
  if (!window.some((item) => item.body.kind === 'message' && item.body.typedBy?.by === 'agent')) {
    return null
  }
  return {
    rootItemId: window[0]?.itemId ?? null,
    askers: [{ kind: 'unknown' }],
    askedBy: [{ kind: 'unknown' }],
    request: null,
    actingOnRequestId: null,
    requestIds: [],
    wokenAt: null,
    typedByAnother: true
  }
}
