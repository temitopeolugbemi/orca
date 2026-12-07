import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { actingShareScopeOf } from './team-share/teammate-view-caller'
import { getActiveRpcScope } from '../runtime/rpc/callers/active-call'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'

export class BotCliInputRefusedError extends Error {
  constructor(
    message = 'Bot CLI input requires a current idle Claude composer with no open approval.'
  ) {
    super(message)
  }
}

/** CLI session records in the installed session store; none until that store can list records. */
export function botCliSessionRecords() {
  const store = getStructuredAgentSessionHost()?.deps.store
  return typeof store?.listRecords === 'function'
    ? store.listRecords().filter((record) => record.kind === 'cli')
    : []
}

export function botCliSessionForPty(ptyId: string) {
  return botCliSessionRecords().find((record) => record.cli?.ptyId === ptyId)
}

export function botCliSessionForPane(paneKey: string) {
  return botCliSessionRecords().find((record) => record.cli?.paneKey === paneKey)
}

export function botCliPtyIsWatchOnly(ptyId: string, scope = getActiveRpcScope()): boolean {
  return actingShareScopeOf(scope) !== null && botCliSessionForPty(ptyId) !== undefined
}

export function assertBotCliPtyMutation(ptyId: string, scope?: RpcCallerScope): void {
  if (botCliPtyIsWatchOnly(ptyId, scope)) {
    throw new BotCliInputRefusedError('Bot CLI sessions are watch-only for teammates.')
  }
}

export function assertBotCliApprovalAnswer(paneKey: string | undefined): void {
  const cli = paneKey ? botCliSessionForPane(paneKey)?.cli : undefined
  if (cli) {
    assertBotCliPtyMutation(cli.ptyId)
  }
}

export function assertBotCliPaneMutation(tabId: string, leafId?: string): void {
  if (!actingShareScopeOf(getActiveRpcScope())) {
    return
  }
  for (const record of botCliSessionRecords()) {
    const paneKey = record.cli?.paneKey
    if (paneKey && (leafId ? paneKey === `${tabId}:${leafId}` : paneKey.startsWith(`${tabId}:`))) {
      assertBotCliPtyMutation(record.cli!.ptyId)
    }
  }
}
