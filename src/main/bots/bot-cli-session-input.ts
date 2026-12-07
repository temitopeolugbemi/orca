import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { actingShareScopeOf } from './team-share/teammate-view-caller'
import { getActiveRpcScope } from '../runtime/rpc/callers/active-call'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { registeredPtyProviders } from '../ipc/pty/provider/registry'
import { collectBotCliPtyMarkers } from '../providers/pty/bot-cli-pty-markers'

export class BotCliInputRefusedError extends Error {
  constructor(
    message = 'Bot CLI input requires a current idle Claude composer with no open approval.'
  ) {
    super(message)
  }
}

/** CLI session records in the installed session store; none until that store can list records. */
export function botCliSessionRecords() {
  try {
    const store = getStructuredAgentSessionHost()?.deps.store
    return typeof store?.listRecords === 'function'
      ? store.listRecords().filter((record) => record.kind === 'cli')
      : []
  } catch {
    return []
  }
}

function botCliPtys() {
  const ptys = collectBotCliPtyMarkers(registeredPtyProviders().map(({ provider }) => provider))
  for (const record of botCliSessionRecords()) {
    if (record.cli) {
      ptys.set(record.cli.ptyId, { paneKey: record.cli.paneKey })
    }
  }
  return ptys
}

export function isBotCliPty(ptyId: string): boolean {
  return botCliPtys().has(ptyId)
}

export function botCliSessionForPty(ptyId: string) {
  return botCliSessionRecords().find((record) => record.cli?.ptyId === ptyId)
}

export function botCliSessionForPane(paneKey: string) {
  return botCliSessionRecords().find((record) => record.cli?.paneKey === paneKey)
}

export function botCliPtyIsWatchOnly(ptyId: string, scope = getActiveRpcScope()): boolean {
  return actingShareScopeOf(scope) !== null && isBotCliPty(ptyId)
}

export function assertBotCliPtyMutation(ptyId: string, scope?: RpcCallerScope): void {
  if (botCliPtyIsWatchOnly(ptyId, scope)) {
    throw new BotCliInputRefusedError('Bot CLI sessions are watch-only for teammates.')
  }
}

export function assertBotCliApprovalAnswer(paneKey: string | undefined): void {
  if (paneKey) {
    for (const [ptyId, marker] of botCliPtys()) {
      if (marker.paneKey === paneKey) {
        assertBotCliPtyMutation(ptyId)
      }
    }
  }
}

export function assertBotCliPaneMutation(tabId: string, leafId?: string): void {
  if (!actingShareScopeOf(getActiveRpcScope())) {
    return
  }
  for (const [ptyId, { paneKey }] of botCliPtys()) {
    if (paneKey && (leafId ? paneKey === `${tabId}:${leafId}` : paneKey.startsWith(`${tabId}:`))) {
      assertBotCliPtyMutation(ptyId)
    }
  }
}
