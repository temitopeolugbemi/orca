import type {
  AgentHookEventPayload,
  HostTurnRecord
} from '../../../shared/agent-hook-listener/listener-event'

const turns = new WeakMap<AgentHookEventPayload, HostTurnRecord>()

export function rememberAppliedHookTurn(
  event: AgentHookEventPayload,
  applied: AgentHookEventPayload
): void {
  if (applied.hostTurn) {
    turns.set(event, applied.hostTurn)
  }
}

export function appliedHookTurn(event: AgentHookEventPayload): HostTurnRecord | undefined {
  return turns.get(event)
}
