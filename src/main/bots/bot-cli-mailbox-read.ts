import type { BotCliToolCaller } from '../../shared/bots/bot-cli-mailbox-tool'
import { agentSessionLeaseAdmitsWriter } from '../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { ptyToolGrantKey } from '../daemon/protocol/daemon-pty-tool-grant'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readActingSessionRecord } from '../runtime/rpc/orchestration/callers/orchestration-session-caller'
import { CheckMailReconciliation } from '../runtime/rpc/methods/orchestration/messaging/check-mail-reconciliation'
import { sessionMailTaker } from '../runtime/orchestration/db/messages/mail-taker'
import { resolveOrcaSessionParty } from '../runtime/orchestration/addressing/orchestration-party'
import {
  exposeMessages,
  withReplyFollowUps,
  withReportItems
} from '../runtime/rpc/methods/orchestration/messaging/mailbox-message-receipt'
import { botSessionRecord } from './bot-session-record'

const checkedMessages = new WeakMap<OrcaRuntimeService, Map<string, string>>()

function readIdentity(identity: BotCliToolCaller, fence: number): string {
  return JSON.stringify([
    identity.botId,
    identity.sessionId,
    identity.grantKey,
    identity.daemonInstance,
    fence
  ])
}

export function botCliMessageWasRead(
  runtime: OrcaRuntimeService,
  identity: BotCliToolCaller,
  messageId: string,
  fence: number
): boolean {
  return checkedMessages.get(runtime)?.get(messageId) === readIdentity(identity, fence)
}

export async function readBotCliMessage(
  runtime: OrcaRuntimeService,
  caller: () => BotCliToolCaller | null,
  messageId: string,
  signal?: AbortSignal
) {
  const identity = caller()
  if (!identity || botSessionRecord(identity.sessionId)?.kind !== 'cli') {
    throw new Error('bot_cli_identity_required')
  }
  const { sessionId, record } = await readActingSessionRecord(
    runtime,
    identity.sessionId,
    'orchestration.check'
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
    if (message.read) {
      throw new Error('bot_cli_delivery_already_checked')
    }
    return message
  }
  const message = revalidate()
  const reader = {
    ...resolveOrcaSessionParty(sessionId, db),
    sessionId,
    workspaceId: record.location.workspaceId
  }
  const reconciliation = new CheckMailReconciliation(
    runtime,
    db,
    sessionMailTaker(sessionId),
    signal
  )
  try {
    const result = await reconciliation.takeDirect({
      selected: [message],
      revalidate,
      respond: (messages) => {
        if (messages.length !== 1) {
          throw new Error('bot_cli_delivery_already_checked')
        }
        return withReplyFollowUps(runtime, db, reader, {
          messages: exposeMessages(messages),
          count: messages.length
        })
      }
    })
    const response = await withReportItems(runtime, db, result)
    let checked = checkedMessages.get(runtime)
    if (!checked) {
      checked = new Map()
      checkedMessages.set(runtime, checked)
    }
    checked.set(messageId, readIdentity(identity, record.lease.runtimeFence))
    return response
  } finally {
    reconciliation.dispose()
  }
}
