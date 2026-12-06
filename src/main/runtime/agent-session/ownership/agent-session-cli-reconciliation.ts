import type {
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isProvenDeadProbe,
  type AgentSessionOwnerProbe
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { agentSessionReconciliationTargetMatches } from './agent-session-reconciliation-target'
import { applyAgentSessionRestartAdjudication } from './agent-session-restart-lease-transitions'
import { withLease } from './agent-session-lease-transitions'

export type CliReconciliation = {
  expected: AgentSessionRecord
  probe: AgentSessionOwnerProbe
  process?: AgentSessionProcessIdentity
  now: number
  leaseTtlMs: number
}

export function reconcileAgentSessionCli(
  record: AgentSessionRecord,
  input: CliReconciliation
): AgentSessionRecord {
  if (
    record.kind !== 'cli' ||
    !record.cli ||
    !agentSessionReconciliationTargetMatches(record, input.expected)
  ) {
    throw new Error('agent_session_checkpoint_stale')
  }
  if (record.cli.endedAt !== null) {
    return record
  }
  if (input.probe.outcome === 'identity-matched' && input.process) {
    const token = record.lease.ownerProcess?.spawnToken ?? record.lease.reservedSpawnToken
    if (!token || token !== input.process.spawnToken || input.process.processStartTimeMs === null) {
      throw new Error('agent_session_identity_required')
    }
    return withLease(record, {
      ...record.lease,
      ownerProcess: input.process,
      claimStatus: 'live',
      handoffStage: null,
      handoffOperationId: null,
      unreconciled: false,
      lastRenewedAt: input.now,
      leaseDeadlineAt: input.now + input.leaseTtlMs
    })
  }
  if (isProvenDeadProbe(input.probe) || input.probe.outcome === 'reservation-unused') {
    const next = applyAgentSessionRestartAdjudication({
      record,
      probe: input.probe,
      now: input.now
    })
    if (next.lease.claimStatus === 'released') {
      return { ...next, cli: { ...record.cli, endedAt: Math.max(record.cli.startedAt, input.now) } }
    }
  }
  return withLease(record, { ...record.lease, unreconciled: false, handoffStage: 'recovering' })
}
