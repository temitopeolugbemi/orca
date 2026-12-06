import { randomUUID } from 'node:crypto'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseIsReleased,
  type AgentSessionOwnerProbe
} from '../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { removeBotCliSessionInstructions } from './bot-cli-session-instructions'
import { revokeBotCliSessionGrant } from './bot-cli-session-tools'

export async function reserveBotCliSessionLease(
  store: AgentSessionRecordStore,
  record: AgentSessionRecord,
  claimKeyId: string
): Promise<AgentSessionRecord> {
  const now = Date.now()
  const operationId = mintAgentSessionOperationId(now)
  const reserved = await store.reserveOwner({
    sessionId: record.sessionId,
    location: record.location,
    provider: record.provider,
    accountHome: record.accountHome,
    expectedFence: record.lease.runtimeFence,
    spawnToken: randomUUID(),
    claimKeyId,
    handoffOperationId: operationId,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: `bot-cli:${record.cli!.botId}`,
      operationId,
      fingerprint: record.sessionId
    },
    now
  })
  return reserved.record
}

export async function proveBotCliSessionLease(
  store: AgentSessionRecordStore,
  reserved: AgentSessionRecord,
  pid: number
): Promise<AgentSessionRecord> {
  await store.commitProcessIdentity({
    sessionId: reserved.sessionId,
    fence: reserved.lease.runtimeFence,
    process: {
      hostId: store.hostId,
      pid,
      processStartTimeMs: await readProcessStartTimeMs(pid),
      spawnToken: reserved.lease.reservedSpawnToken!
    },
    now: Date.now()
  })
  return store.proveOwner({
    sessionId: reserved.sessionId,
    fence: reserved.lease.runtimeFence,
    now: Date.now()
  })
}

export async function endBotCliSession(
  store: AgentSessionRecordStore,
  record: AgentSessionRecord,
  probe: Extract<AgentSessionOwnerProbe, { outcome: 'exit-observed' | 'reservation-unused' }>
): Promise<void> {
  await revokeBotCliSessionGrant(record)
  if (!agentSessionLeaseIsReleased(record.lease)) {
    await store
      .evictProvenDeadOwner({
        sessionId: record.sessionId,
        expectedFence: record.lease.runtimeFence,
        probe,
        now: Date.now()
      })
      .catch((error: unknown) => {
        const current = store.getRecord(record.sessionId)
        if (!current || !agentSessionLeaseIsReleased(current.lease)) {
          throw error
        }
      })
  }
  await store.updateRecord(record.sessionId, {
    kind: 'cli-ended',
    ptyId: record.cli!.ptyId,
    now: Date.now()
  })
  await removeBotCliSessionInstructions(record.sessionId)
}
