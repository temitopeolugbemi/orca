import type {
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isProvenDeadProbe,
  type AgentSessionOwnerProbe
} from '../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  AGENT_SESSION_LEASE_TTL_MS,
  type AgentSessionRecordStore
} from '../runtime/agent-session/records/agent-session-record-store'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { readBotCliDaemonStatus, revokeBotCliSessionGrant } from './bot-cli-session-tools'
import { removeBotCliSessionInstructions } from './bot-cli-session-instructions'

type Proof = { probe: AgentSessionOwnerProbe; process?: AgentSessionProcessIdentity }
const unknown = (reason: string): Proof => ({ probe: { outcome: 'indeterminate', reason } })

export async function probeBotCliSession(
  record: AgentSessionRecord,
  hostId: string
): Promise<Proof> {
  if (
    !record.cli ||
    record.location.executionHostId !== 'local' ||
    (record.lease.ownerProcess && record.lease.ownerProcess.hostId !== hostId)
  ) {
    return unknown('The CLI process belongs to another host.')
  }
  if (
    record.cli.daemonInstance &&
    record.lease.claimStatus === 'released' &&
    !record.lease.ownerProcess &&
    !record.lease.reservedSpawnToken &&
    !record.cli.spawnToken
  ) {
    return { probe: { outcome: 'reservation-unused' } }
  }
  const status = await readBotCliDaemonStatus(record)
  if (status.state === 'gone') {
    return {
      probe: { outcome: record.lease.ownerProcess ? 'exit-observed' : 'reservation-unused' }
    }
  }
  if (status.state === 'mismatch') {
    return { probe: { outcome: 'identity-mismatch', field: 'spawn-token' } }
  }
  if (status.state !== 'running') {
    return unknown('The terminal daemon has not confirmed the CLI process.')
  }
  const owner = record.lease.ownerProcess
  const spawnToken = owner?.spawnToken ?? record.lease.reservedSpawnToken
  const expected = owner?.processStartTimeMs ?? status.processStartTimeMs
  if (!spawnToken || expected === null || (owner && owner.processStartTimeMs === null)) {
    return unknown('The CLI process has no recorded start time.')
  }
  const observed = await readProcessStartTimeMs(status.pid)
  if (observed === null) {
    return unknown('The CLI process start time is unavailable.')
  }
  if (
    (owner && owner.pid !== status.pid) ||
    observed !== expected ||
    (status.processStartTimeMs !== null && status.processStartTimeMs !== expected)
  ) {
    return { probe: { outcome: 'identity-mismatch', field: 'process-start-time' } }
  }
  const confirmed = await readBotCliDaemonStatus(record)
  if (confirmed.state === 'gone') {
    return { probe: { outcome: owner ? 'exit-observed' : 'reservation-unused' } }
  }
  if (
    confirmed.state !== 'running' ||
    confirmed.pid !== status.pid ||
    confirmed.incarnationId !== status.incarnationId ||
    confirmed.processStartTimeMs !== status.processStartTimeMs
  ) {
    return unknown('The terminal changed during CLI process verification.')
  }
  return {
    probe: { outcome: 'identity-matched', matchedOn: ['process-start-time', 'spawn-token'] },
    process: { hostId, pid: status.pid, processStartTimeMs: observed, spawnToken }
  }
}

export async function reconcileBotCliSession(
  store: AgentSessionRecordStore,
  record: AgentSessionRecord
): Promise<AgentSessionRecord> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (record.cli?.endedAt !== null) {
      return record
    }
    const proof = await probeBotCliSession(record, store.hostId)
    let next: AgentSessionRecord
    try {
      next = await store.updateRecord(record.sessionId, {
        kind: 'cli-reconcile',
        reconciliation: {
          expected: record,
          ...proof,
          now: Date.now(),
          leaseTtlMs: AGENT_SESSION_LEASE_TTL_MS
        }
      })
    } catch (error) {
      const current = store.getRecord(record.sessionId)
      if (
        !(error instanceof Error) ||
        error.message !== 'agent_session_checkpoint_stale' ||
        !current
      ) {
        throw error
      }
      record = current
      continue
    }
    if (
      (isProvenDeadProbe(proof.probe) || proof.probe.outcome === 'reservation-unused') &&
      next.cli?.endedAt !== null
    ) {
      await revokeBotCliSessionGrant(record)
      await removeBotCliSessionInstructions(record.sessionId)
    }
    return next
  }
  throw new Error('agent_session_checkpoint_stale')
}

export async function reconcileBotCliSessions(
  store: AgentSessionRecordStore,
  sessionId?: string,
  fresh = false,
  unreserved?: ReadonlySet<string>
): Promise<void> {
  const records = sessionId ? [store.getRecord(sessionId)] : store.listRecords()
  for (const record of records) {
    if (record?.kind === 'cli' && record.cli?.endedAt !== null && sessionId === undefined) {
      await revokeBotCliSessionGrant(record)
      await removeBotCliSessionInstructions(record.sessionId)
      continue
    }
    if (
      record?.kind === 'cli' &&
      record.cli?.endedAt === null &&
      (unreserved?.has(record.sessionId) ||
        record.lease.unreconciled ||
        record.lease.handoffStage === 'recovering' ||
        (fresh && record.cli.daemonInstance !== undefined))
    ) {
      await reconcileBotCliSession(store, record)
    }
  }
}
