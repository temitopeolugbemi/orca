import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import type { SenderSnapshotResolver } from '../runtime/orchestration/mailbox/senders/agent-message-sender'
import { structuredMailMessage } from '../runtime/orchestration/mailbox/structured-mail/structured-mail-source'
import { botCliStoredDelivery } from './bot-cli-home-delivery'
import { botCliSessionForPty } from './bot-cli-session-input'
import { stageBotCliTurnInput } from './bot-cli-turn-input'
import { recordBotCliTurn } from './bot-cli-turn-journal'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botSessionRecord } from './bot-session-record'

function mailInput(
  db: OrchestrationDb,
  message: MessageRow,
  sessionId: string,
  senderSnapshot: SenderSnapshotResolver
) {
  return {
    id: `mail:${message.id}`,
    body:
      botCliStoredDelivery(message) ??
      structuredMailMessage({
        db,
        message,
        mailboxHandle: message.to_handle,
        sessionId,
        dispatchId: null,
        cliCommand: 'orca',
        senderSnapshot,
        followUp: undefined
      }).body
  }
}

/** Staged before bytes; only a proven refusal may take the provenance back. */
export function stageBotCliMail(
  ptyId: string,
  ids: readonly string[],
  db: OrchestrationDb | null,
  senderSnapshot: SenderSnapshotResolver
): (() => void) | undefined {
  const record = botCliSessionForPty(ptyId)
  if (!record || !db) {
    return undefined
  }
  const rollback = ids.map((id) => {
    const message = db.getMessageById(id)
    if (!message) {
      throw new Error('CLI delivery provenance is missing')
    }
    const input = mailInput(db, message, record.sessionId, senderSnapshot)
    return stageBotCliTurnInput(
      ptyId,
      input.id,
      input.body,
      () => db.getMessageById(id)?.to_handle === message.to_handle
    )
  })
  return () => rollback.forEach((undo) => undo())
}

/** Check can expose mail without a pointer; it joins that mail's stamps to the active CLI turn. */
export function recordBotCliMailRead(
  sessionId: string | undefined,
  messages: readonly MessageRow[],
  db: OrchestrationDb,
  senderSnapshot: () => SenderSnapshotResolver
): Promise<void> | undefined {
  const host = getStructuredAgentSessionHost()
  const record = sessionId ? botSessionRecord(sessionId, host) : undefined
  if (!host || record?.kind !== 'cli' || !messages.length) {
    return
  }
  return recordBotCliTurn(
    host,
    record,
    undefined,
    messages.map((message) => mailInput(db, message, record.sessionId, senderSnapshot()))
  )
}

export function recordBotCliMailResult(
  sessionId: string | undefined,
  result: unknown,
  db: OrchestrationDb,
  senderSnapshot: () => SenderSnapshotResolver
): Promise<void> | undefined {
  if (!sessionId || botSessionRecord(sessionId)?.kind !== 'cli') {
    return
  }
  if (
    !sessionId ||
    !result ||
    typeof result !== 'object' ||
    !('messages' in result) ||
    !Array.isArray(result.messages)
  ) {
    return
  }
  const messages = result.messages.flatMap((value: unknown) => {
    if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string') {
      return []
    }
    const message = db.getMessageById(value.id)
    return message ? [message] : []
  })
  return recordBotCliMailRead(sessionId, messages, db, senderSnapshot)
}
