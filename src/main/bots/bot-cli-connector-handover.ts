import type { BotHomeSession } from '../../shared/bots/bot-home-session'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { botCliStoredDelivery } from './bot-cli-home-delivery'

export function botCliSlackDeliveryKeys(messages: readonly MessageRow[]) {
  return messages.flatMap((message) => {
    const stamp = botCliStoredDelivery(message)?.connectorDelivery
    return stamp?.conversation.source === 'slack'
      ? [stamp.deliveryId, ...(stamp.carried ?? [])].map((deliveryId) => ({
          account: stamp.account,
          deliveryId
        }))
      : []
  })
}

export function botCliRepliesStaying(
  db: OrchestrationDb,
  record: AgentSessionRecord,
  home: BotHomeSession | undefined,
  rows: readonly JournalConnectorReplyRow[]
): JournalConnectorReplyRow[] {
  const cli = record.cli!
  const isHome = home?.kind === 'cli' && home.sessionId === record.sessionId
  const staying = db
    .getAllMessagesForHandle(cli.terminal, -1)
    .filter(
      (message) =>
        message.read || !isHome || db.getStructuredMailSendsForMessages([message.id]).length > 0
    )
  const keys = new Set(
    botCliSlackDeliveryKeys(staying).map(({ account, deliveryId }) => `${account}\0${deliveryId}`)
  )
  // Moved mail is absent from the old mailbox, even if recovery read its outbox row before the move.
  return rows.filter((row) => keys.has(`${row.account}\0${row.deliveryId}`))
}
