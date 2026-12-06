import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { InvalidArgumentError, type RpcContext } from '../runtime/rpc/core'
import { requireStructuredHost } from './bot-structured-host'
import { assertBotCliSessionOwner } from './bot-cli-session-access'
import { endBotCliSession } from './bot-cli-session-lease'

export async function recordBotCliPtyExit(ptyId: string, confirmed: boolean): Promise<void> {
  if (!confirmed) {
    return
  }
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return
  }
  for (const record of store.listRecords()) {
    if (record.kind === 'cli' && record.cli?.ptyId === ptyId) {
      await endBotCliSession(store, record, { outcome: 'exit-observed' }).catch((error: unknown) =>
        console.warn('[bots] Could not record the CLI session end:', error)
      )
    }
  }
}

export async function readBotCliSessionStatus(context: RpcContext, sessionId: string) {
  assertBotCliSessionOwner(context)
  const host = await requireStructuredHost(context.runtime)
  const record = host.deps.store.getRecord(sessionId)
  if (record?.kind !== 'cli' || !record.cli) {
    throw new InvalidArgumentError('The bot CLI session was not found.')
  }
  const { cli } = record
  const verdict = context.runtime.getPtyLivenessVerdict(cli.ptyId)
  const live =
    cli.endedAt === null &&
    verdict?.status !== 'exited' &&
    verdict?.status !== 'unverifiable' &&
    context.runtime.resolveTerminalIdentity(cli.terminal).live
  return { sessionId, kind: record.kind, ...cli, live, lease: record.lease.claimStatus }
}
