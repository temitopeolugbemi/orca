import type { BotCliToolCaller } from '../../shared/bots/bot-cli-mailbox-tool'
import { agentSessionLeaseAdmitsWriter } from '../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { ptyToolGrantKey } from '../daemon/protocol/daemon-pty-tool-grant'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readActingSessionRecord } from '../runtime/rpc/orchestration/callers/orchestration-session-caller'
import { resolveOrcaSessionParty } from '../runtime/orchestration/addressing/orchestration-party'
import {
  ORCHESTRATION_REPLY_METHOD,
  type OrchestrationReplyContext
} from '../runtime/rpc/methods/orchestration/messaging/reply-method'
import { botSessionRecord } from './bot-session-record'
import {
  getQuestionTaker,
  mailTakerKey,
  sessionMailTaker
} from '../runtime/orchestration/db/messages/mail-taker'
import { botCliStoredDelivery } from './bot-cli-home-delivery'
import { replyBotCliConnectorMessage } from './bot-cli-connector-reply'

export async function replyBotCliMessage(
  runtime: OrcaRuntimeService,
  caller: () => BotCliToolCaller | null,
  messageId: string,
  body: string,
  signal?: AbortSignal
) {
  const identity = caller()
  if (!identity || botSessionRecord(identity.sessionId)?.kind !== 'cli') {
    throw new Error('bot_cli_identity_required')
  }
  const { sessionId, record } = await readActingSessionRecord(
    runtime,
    identity.sessionId,
    'orchestration.reply'
  )
  const db = runtime.getOrchestrationDb()
  const revalidate = () => {
    signal?.throwIfAborted()
    const current = botSessionRecord(sessionId)
    const cli = current?.kind === 'cli' ? current.cli : undefined
    const grant = caller()
    if (
      !grant ||
      grant.botId !== identity.botId ||
      grant.sessionId !== sessionId ||
      grant.grantKey !== identity.grantKey ||
      grant.daemonInstance !== identity.daemonInstance ||
      !current ||
      !cli ||
      cli.botId !== identity.botId ||
      cli.endedAt !== null ||
      cli.daemonInstance !== identity.daemonInstance ||
      ptyToolGrantKey(cli.ptyId, cli.spawnToken ?? current.lease.ownerProcess?.spawnToken ?? '') !==
        identity.grantKey ||
      current.lease.runtimeFence !== record.lease.runtimeFence ||
      !agentSessionLeaseAdmitsWriter(current.lease)
    ) {
      throw new Error('bot_cli_identity_required')
    }
    const message = db.getMessageById(messageId)
    if (
      !message ||
      message.to_handle !== cli.terminal ||
      message.delivery_contract !== 'current_delivery'
    ) {
      throw new Error('bot_cli_delivery_not_addressed')
    }
    const taker = getQuestionTaker(db, messageId)
    if (!message.read || (taker !== null && taker !== mailTakerKey(sessionMailTaker(sessionId)))) {
      throw new Error(
        'bot_cli_delivery_not_read: Read this message with mcp__orca__read_message first.'
      )
    }
    if (botCliStoredDelivery(message)?.origin === 'connector') {
      return botCliStoredDelivery(message)
    }
    return null
  }
  const delivery = revalidate()
  if (delivery) {
    return replyBotCliConnectorMessage(runtime, sessionId, messageId, delivery, body, revalidate)
  }
  const orchestrationCaller = {
    ...resolveOrcaSessionParty(sessionId, db),
    sessionId,
    workspaceId: record.location.workspaceId
  }
  const context: OrchestrationReplyContext = {
    runtime,
    orchestrationCaller,
    signal,
    revalidateOrchestrationCaller: revalidate
  }
  return ORCHESTRATION_REPLY_METHOD.handler(
    ORCHESTRATION_REPLY_METHOD.params.parse({
      id: messageId,
      body,
      from: orchestrationCaller.address
    }),
    context
  )
}
