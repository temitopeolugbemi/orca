import { createHash } from 'node:crypto'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Delivered } from './bot-chat-delivery'
import { botSessionRecord } from './bot-session-record'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import { BOT_HOME_MAIL_SENDER as SENDER } from '../../shared/bots/bot-home-mail-sender'
import { rememberBotHomeMail } from './bot-home-mail-routing'
import { botHomeMailbox } from './bot-home-mailbox'
import { isAdmissibleAgentJournalMessageBody } from '../../shared/agent-session/journal/agent-session-journal-schemas'

export function deliverBotCliHome(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionId: string,
  body: AgentJournalMessageItem,
  operationId: string
): Delivered {
  const record = botSessionRecord(sessionId)
  if (record?.kind !== 'cli' || record.cli?.botId !== botId || record.cli.endedAt !== null) {
    throw new Error('bot_cli_home_unavailable')
  }
  const db = runtime.getOrchestrationDb()
  const id = `msg_${createHash('sha256').update(`${botId}:${operationId}`).digest('hex')}`
  const fingerprint = agentSessionSendBodyFingerprint(sessionId, body)
  const payload = JSON.stringify({ botHomeDelivery: { body, operationId } })
  const previous = db.getMessageById(id)
  if (previous && (previous.from_handle !== SENDER || previous.payload !== payload)) {
    throw new Error('bot_home_delivery_conflict')
  }
  const message =
    previous ??
    db.insertMessage({
      id,
      from: SENDER,
      to: botHomeMailbox(sessionId),
      subject: 'Message to Home',
      body: body.blocks
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('\n'),
      type: 'status',
      orcaAuthored: 'bot-home',
      payload,
      deliveryContract: 'current_delivery'
    })
  rememberBotHomeMail(runtime, botId, message.id)
  runtime.notifyMessageArrived(message.to_handle, message.type)
  return {
    sessionId,
    fingerprint,
    outcome: {
      kind: 'sent',
      clientMessageId: operationId,
      commandFingerprint: fingerprint,
      submission: undefined
    }
  }
}

export function botCliStoredDelivery(message: MessageRow): AgentJournalMessageItem | null {
  if (message.from_handle !== SENDER || !message.payload) {
    return null
  }
  const value: unknown = JSON.parse(message.payload)
  const delivery =
    value && typeof value === 'object' && 'botHomeDelivery' in value ? value.botHomeDelivery : null
  const body = delivery && typeof delivery === 'object' && 'body' in delivery ? delivery.body : null
  if (!isAdmissibleAgentJournalMessageBody(body) || body.role !== 'user') {
    throw new Error('bot_home_delivery_unreadable')
  }
  return body
}
