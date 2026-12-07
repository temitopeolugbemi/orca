import type { AgentJournalTypedBy } from '../../shared/agent-session/journal/agent-journal-typed-by'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botCliSessionForPane, botCliSessionForPty } from './bot-cli-session-input'
import { recordBotCliTurn } from './bot-cli-turn-journal'
import { appliedHookTurn } from '../agent-hooks/server/server-applied-hook-turn'
import { botCliMailboxNotice } from '../../shared/bots/bot-cli-mailbox-tool'

type Input = { id: string; body: AgentJournalMessageItem; writers: number; current: () => boolean }
const pending = new Map<string, Map<string, Input>>()
const prompts = new Map<string, string>()

export function forgetBotCliTurnInput(ptyId: string): void {
  pending.delete(ptyId)
  prompts.delete(ptyId)
}

export function stageBotCliTurnInput(
  ptyId: string,
  id: string,
  body: AgentJournalMessageItem,
  current = () => true
): () => void {
  let inputs = pending.get(ptyId)
  if (!inputs) {
    inputs = new Map()
    pending.set(ptyId, inputs)
  }
  const entry = inputs.get(id) ?? { id, body, writers: 0, current }
  entry.writers++
  inputs.set(id, entry)
  return () => {
    entry.writers--
    if (entry.writers === 0 && inputs.get(id) === entry) {
      inputs.delete(id)
    }
    if (!inputs.size && pending.get(ptyId) === inputs) {
      pending.delete(ptyId)
    }
  }
}

export function stageBotCliTypist(
  ptyId: string,
  typedBy: AgentJournalTypedBy
): (() => void) | undefined {
  if (!botCliSessionForPty(ptyId)) {
    return undefined
  }
  return stageBotCliTurnInput(ptyId, `input:${JSON.stringify(typedBy)}`, {
    kind: 'message',
    role: 'user',
    blocks: [],
    typedBy
  })
}

export function observeBotCliTurn(event: AgentHookEventPayload): void {
  if (event.isReplay || event.toolAgentId || event.payload.agentType !== 'claude') {
    return
  }
  const record = botCliSessionForPane(event.paneKey)
  const host = getStructuredAgentSessionHost()
  if (!record?.cli || !host) {
    return
  }
  if (event.hookEventName === 'SessionEnd') {
    forgetBotCliTurnInput(record.cli.ptyId)
    return
  }
  const boundary = appliedHookTurn(event) ?? event.hostTurn
  if (
    event.hookEventName !== 'UserPromptSubmit' ||
    !boundary ||
    boundary.currentTurnKey === 'seed'
  ) {
    return
  }
  const key = `${boundary.owner}:${boundary.currentTurnKey}`
  if (prompts.get(record.cli.ptyId) === key) {
    return
  }
  prompts.set(record.cli.ptyId, key)
  const staged = [...(pending.get(record.cli.ptyId)?.values() ?? [])]
  const inputs = staged.filter((input) => input.current())
  pending.delete(record.cli.ptyId)
  const text = event.payload.prompt ?? ''
  const messageIds = inputs.flatMap(({ id }) => (id.startsWith('mail:') ? [id.slice(5)] : []))
  const mailPrompt = messageIds.length > 0 && text.trim() === botCliMailboxNotice(messageIds).trim()
  const promptInputs = inputs.filter(
    ({ id, body }) => !mailPrompt || !id.startsWith('input:') || body.typedBy?.by !== 'host'
  )
  const bodies = promptInputs.length
    ? promptInputs.map(({ id, body }) => ({
        id,
        body: body.typedBy ? { ...body, blocks: [{ type: 'text' as const, text }] } : body
      }))
    : [
        {
          id: 'unstamped',
          body: {
            kind: 'message' as const,
            role: 'user' as const,
            blocks: [{ type: 'text' as const, text }],
            // Owner window typing is always stamped; a prompt no Orca path stamped acts for no one.
            typedBy: { by: 'agent' as const }
          }
        }
      ]
  void recordBotCliTurn(host, record, key, bodies).catch((error: unknown) =>
    console.warn('[bots] CLI turn attribution unavailable', error)
  )
}
