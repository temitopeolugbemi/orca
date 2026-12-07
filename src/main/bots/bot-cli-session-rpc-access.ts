import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { actingShareScopeOf } from './team-share/teammate-view-caller'
import { botCliSessionRecords } from './bot-cli-session-input'

const READ_METHODS = new Set(['terminal.read', 'terminal.subscribe', 'terminal.wait'])

function targetRecord(params: unknown) {
  if (!params || typeof params !== 'object') {
    return undefined
  }
  const fields = ['terminal', 'handle', 'ptyId', 'paneKey', 'sessionId', 'worker']
  const targets = Object.entries(params)
    .filter(([key, value]) => fields.includes(key) && typeof value === 'string')
    .map(([, value]) => value)
  return botCliSessionRecords().find(
    (record) =>
      record.cli &&
      [record.cli.terminal, record.cli.ptyId, record.cli.paneKey, record.sessionId].some((id) =>
        targets.includes(id)
      )
  )
}

export function botCliWatchReadAllowed(
  scope: RpcCallerScope,
  method: string,
  params: unknown
): boolean {
  if (
    scope.kind === 'bot-share' &&
    !scope.workspaceTier &&
    ['terminal.multiplex', 'terminal.unsubscribe'].includes(method)
  ) {
    return true
  }
  return (
    scope.kind === 'bot-share' &&
    READ_METHODS.has(method) &&
    params !== null &&
    typeof params === 'object' &&
    'terminal' in params &&
    targetRecord({ terminal: params.terminal })?.cli?.botId === scope.botId
  )
}

export function botCliTeammateCallRefused(
  scope: RpcCallerScope,
  method: string,
  params: unknown
): boolean {
  return (
    actingShareScopeOf(scope) !== null &&
    !READ_METHODS.has(method) &&
    targetRecord(params) !== undefined
  )
}
