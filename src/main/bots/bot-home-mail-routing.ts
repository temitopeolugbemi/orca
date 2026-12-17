import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeMailbox } from './bot-home-mailbox'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import { botSessionRecord } from './bot-session-record'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botCliSlackDeliveryKeys } from './bot-cli-connector-handover'

// Home switches queued across a host restart belong to the next phase.
const pending = new WeakMap<OrcaRuntimeService, Map<string, Set<string>>>()

export function rememberBotHomeMail(
  runtime: OrcaRuntimeService,
  botId: string,
  messageId: string
): void {
  let bots = pending.get(runtime)
  if (!bots) {
    bots = new Map()
    pending.set(runtime, bots)
  }
  let ids = bots.get(botId)
  if (!ids) {
    ids = new Set()
    bots.set(botId, ids)
  }
  ids.add(messageId)
}

/** A pointer carries no content. Unread mail still behind it can follow Home without a second insert. */
export async function rehomeBotMail(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string
): Promise<void> {
  const home = runtime.bots.list().find((bot) => bot.id === botId)?.home
  const source = home?.kind === 'cli' ? botSessionRecord(home.sessionId) : null
  if (!source?.cli || source.cli.endedAt === null) {
    return
  }
  const db = runtime.getOrchestrationDb()
  const ids = pending.get(runtime)?.get(botId) ?? new Set<string>()
  for (const row of db.getAllMessagesForHandle(source.cli.terminal, -1)) {
    ids.add(row.id)
  }
  const to = botHomeMailbox(sessionId)
  const messages = [...ids].flatMap((id) => {
    const row = db.getMessageById(id)
    if (row && row.to_handle !== source.cli!.terminal) {
      return []
    }
    if (!row || row.read) {
      ids.delete(id)
      return []
    }
    // A chat's journal admission already owns that content, including an uncertain handoff.
    if (db.getStructuredMailSendsForMessages([id]).length) {
      return []
    }
    return row.to_handle === to ? [] : [row]
  })
  const keys = botCliSlackDeliveryKeys(messages)
  if (keys.length > 0) {
    const journal = getStructuredAgentSessionHost()?.deps.store.connectorReplies()
    if (!journal) {
      throw new Error('bot_home_connector_handover_unavailable')
    }
    // Release before moving mail: a crash here retries from its durable CLI mailbox.
    await journal.handover(source.sessionId, keys)
  }
  const moved = runLifecycleWriteTransaction(db.db, 'bot_home_mail', () => {
    for (const row of messages) {
      db.db
        .prepare(`UPDATE messages SET to_handle = ?, delivered_at = NULL,
        pointer_enter_pending = 0, pointer_pty_id = NULL, pointer_process_incarnation = NULL
        WHERE id = ? AND read = 0`)
        .run(to, row.id)
    }
    return messages
  })
  for (const type of new Set(moved.map((row) => row.type))) {
    runtime.notifyMessageArrived(to, type)
  }
}
