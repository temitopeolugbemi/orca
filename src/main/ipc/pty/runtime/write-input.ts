import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { stageBotCliTypist } from '../../../bots/bot-cli-turn-input'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { ptyOwnership } from '../provider/ownership-state'
import { getProviderForPty } from '../provider/registry'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import {
  writeRefused,
  writeUnverifiable,
  isSettledWrite,
  type WriteSettlement
} from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import {
  isDrivingInputKind,
  type TerminalInputKind
} from '../../../../shared/terminal/input/terminal-input-kind'
import {
  assertBotCliPtyMutation,
  botCliSessionForPty,
  isBotCliPty,
  BotCliInputRefusedError
} from '../../../bots/bot-cli-session-input'
import { getActiveRpcCaller, getActiveRpcTypedBy } from '../../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'

type RuntimeWriteDeps = Pick<PtyRuntimeControllerDeps, 'runtime'>

export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind
): boolean
export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  options: { waitForSettlement: true }
): WriteSettlement | Promise<WriteSettlement>
export function writePtyFromRuntimeController(
  deps: RuntimeWriteDeps,
  ptyId: string,
  data: string,
  inputKind: TerminalInputKind,
  options?: { waitForSettlement: true }
): boolean | WriteSettlement | Promise<WriteSettlement> {
  assertBotCliPtyMutation(ptyId)
  if (deps.runtime?.assertBotCliInput) {
    deps.runtime.assertBotCliInput(ptyId)
  } else if (isAgentRpcCaller(getActiveRpcCaller()) && isBotCliPty(ptyId)) {
    throw new BotCliInputRefusedError()
  }
  const observeAcceptedInput = (): void => {
    if (isDrivingInputKind(inputKind) && ptyOwnership.get(ptyId) === LOCAL_EXECUTION_HOST_ID) {
      deps.runtime?.observeClaudeTerminalEvidence?.(ptyId, { kind: 'input', data })
      deps.runtime?.noteRuntimeTerminalInput?.(ptyId)
    }
  }
  let provider: IPtyProvider
  try {
    provider = getProviderForPty(ptyId)
  } catch {
    return options?.waitForSettlement ? writeRefused('provider_unavailable') : false
  }
  const typedBy =
    getActiveRpcTypedBy() ??
    (isAgentRpcCaller(getActiveRpcCaller()) ? { by: 'agent' as const } : undefined)
  const stamp = () => {
    if (!data || !typedBy || !botCliSessionForPty(ptyId)) {
      return undefined
    }
    const rollback = deps.runtime?.terminalRunFacts.stageInputStamp(ptyId, typedBy)
    const rollbackTurn = stageBotCliTypist(ptyId, typedBy)
    return () => {
      rollback?.()
      rollbackTurn?.()
    }
  }
  if (options?.waitForSettlement) {
    // Refuse unsupported settlement before effects; fire-and-forget acceptance cannot clear durable mailbox reservations.
    if (!provider.writeWithSettlement) {
      return writeRefused('provider_cannot_settle')
    }
    deps.runtime?.terminalRunFacts?.recordInput(ptyId, inputKind, data)
    const rollback = stamp()
    try {
      const result = provider.writeWithSettlement(ptyId, data)
      const observe = (settlement: WriteSettlement): WriteSettlement => {
        if (settlement.outcome === 'refused') {
          rollback?.()
        }
        if (settlement.outcome === 'accepted') {
          observeAcceptedInput()
        }
        return settlement
      }
      return isSettledWrite(result) ? observe(result) : result.then(observe)
    } catch {
      // A synchronous throw cannot prove the transport took nothing.
      return writeUnverifiable('provider_threw_after_handoff', true)
    }
  }
  deps.runtime?.terminalRunFacts?.recordInput(ptyId, inputKind, data)
  const rollback = stamp()
  try {
    const accepted = provider.write(ptyId, data) !== false
    if (accepted) {
      observeAcceptedInput()
    } else {
      rollback?.()
    }
    return accepted
  } catch {
    return false
  }
}
