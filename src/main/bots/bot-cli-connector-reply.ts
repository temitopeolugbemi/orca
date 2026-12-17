import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { JOURNAL_CONNECTOR_REPLY_PROSE_BYTES } from '../../shared/agent-session/journal/journal-connector-reply'
import { capAnswer } from '../connector-cloud/connector-snapshot'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export async function replyBotCliConnectorMessage(
  runtime: OrcaRuntimeService,
  sessionId: string,
  messageId: string,
  delivery: AgentJournalMessageItem,
  body: string,
  revalidate: () => unknown
) {
  const source =
    delivery.connectorConversation?.source ?? delivery.connectorDelivery?.conversation.source
  if (source !== 'slack') {
    throw new Error(
      `bot_cli_connector_reply_unavailable: Replies to ${source ?? 'this connector'} from a CLI Home aren't available yet. Do not retry.`
    )
  }
  const stamp = delivery.connectorDelivery
  const journal = getStructuredAgentSessionHost()?.deps.store.connectorReplies()
  if (!stamp || stamp.conversation.source !== source || !journal) {
    throw new Error(
      'bot_cli_connector_reply_unavailable: Slack delivery has no reply outbox admission.'
    )
  }
  const ids = [...new Set([stamp.deliveryId, ...(stamp.carried ?? [])])]
  const rows = await journal.read(sessionId)
  revalidate()
  if (
    ids.some((id) => {
      const row = rows.find((row) => row.account === stamp.account && row.deliveryId === id)
      return (
        !row ||
        row.fill ||
        row.cut ||
        row.claimMessageId ||
        row.conversation.source !== source ||
        row.conversation.externalId !== stamp.conversation.externalId
      )
    })
  ) {
    throw new Error('bot_cli_delivery_already_replied: This delivery has no open reply row.')
  }
  const prose = capAnswer(body, JOURNAL_CONNECTOR_REPLY_PROSE_BYTES)
  if (
    !(await journal.fillOutcomes(
      ids.map((deliveryId) => ({
        account: stamp.account,
        deliveryId,
        answerDeliveryId: stamp.deliveryId,
        outcome: 'answered',
        prose
      })),
      revalidate
    ))
  ) {
    throw new Error('bot_cli_delivery_already_replied: This delivery has no open reply row.')
  }
  runtime.getConnectorCloud()?.repliesFilled()
  return { messageId, deliveryId: stamp.deliveryId, queued: true }
}
