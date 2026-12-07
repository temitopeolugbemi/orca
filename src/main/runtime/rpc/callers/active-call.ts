import { AsyncLocalStorage } from 'node:async_hooks'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type { RpcCallerIdentity } from './rpc-caller-identity'
import type { RpcCallerScope } from './rpc-caller-scope'
import type { RpcContext } from '../core'
import type { AgentJournalTypedBy } from '../../../../shared/agent-session/journal/agent-journal-typed-by'
import { typedByOf } from './rpc-caller-typed-by'

type ActiveRpcCall = {
  caller: RpcCallerIdentity | undefined
  agentSessionId: string | undefined
  scope?: RpcCallerScope
  typedBy?: AgentJournalTypedBy
  /** The desktop installation a paired device's socket declared, when it declared one. */
  clientInstanceId?: string
}

// Lets code far below a handler tell an agent's CLI call from a person's relayed input.
const activeCall = new AsyncLocalStorage<ActiveRpcCall>()

export function runWithActiveRpcCaller<T>(
  caller: RpcCallerIdentity | undefined,
  run: () => T,
  claimedAgentSessionId?: string,
  clientInstanceId?: string
): T {
  // Only this host's CLI can name a chat here; as in the handoff card, other callers act for a person.
  const agentSessionId =
    caller?.kind === 'local-cli' && claimedAgentSessionId && isOrcaSessionId(claimedAgentSessionId)
      ? claimedAgentSessionId
      : undefined
  return activeCall.run(
    { caller, agentSessionId, ...(clientInstanceId ? { clientInstanceId } : {}) },
    run
  )
}

/** The caller of the RPC handler this code runs under; undefined outside any handler. */
export function getActiveRpcCaller(): RpcCallerIdentity | undefined {
  return activeCall.getStore()?.caller
}

export function getActiveRpcClientInstanceId(): string | undefined {
  return activeCall.getStore()?.clientInstanceId
}

/** The chat whose agent sent this call, as its CLI claims it: display attribution, never authority. */
export function getActiveRpcAgentSessionId(): string | undefined {
  return activeCall.getStore()?.agentSessionId
}

/** Re-enters this call later, for work a queue runs from inside another caller's call. */
export function captureActiveRpcCall(): <T>(run: () => T) => T {
  const call = activeCall.getStore()
  return (run) => (call ? activeCall.run(call, run) : activeCall.exit(run))
}

export function getActiveRpcScope(): RpcCallerScope | undefined {
  return activeCall.getStore()?.scope
}

export function getActiveRpcTypedBy(): AgentJournalTypedBy | undefined {
  return activeCall.getStore()?.typedBy
}

export function runWithActiveRpcContext<T>(
  context: RpcContext,
  run: (context: RpcContext) => T,
  claimedAgentSessionId?: string
): T {
  return runWithActiveRpcCaller(
    context.caller,
    () => {
      const call = activeCall.getStore()!
      return activeCall.run(
        { ...call, scope: context.callerScope, typedBy: typedByOf(context) },
        () => {
          const capture = captureActiveRpcCall()
          const register = context.registerBinaryStreamHandler
          return run({
            ...context,
            // Stream frames arrive after the subscribing call has returned.
            registerBinaryStreamHandler: register
              ? (id, handler) => register(id, (frame) => capture(() => handler(frame)))
              : undefined
          })
        }
      )
    },
    claimedAgentSessionId,
    context.deviceSelf?.clientInstanceId()
  )
}
