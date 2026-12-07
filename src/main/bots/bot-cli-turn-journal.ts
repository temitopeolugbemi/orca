import { createHash } from 'node:crypto'
import { openAgentSessionJournal } from '../native-chat/agent-session-journal/journal-store-factory'
import type { AgentSessionJournal } from '../native-chat/agent-session-journal/journal-store'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionLeaseAdmitsWriter } from '../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { botSessionRecord } from './bot-session-record'

type Host = Pick<StructuredAgentSessionHost, 'deps'>
type Turn = { key: string; opener: string }
type Slot = {
  journal: Promise<AgentSessionJournal>
  writes: Promise<void>
  turn?: Turn
}
const hosts = new WeakMap<Host['deps'], Map<string, Slot>>()

function slotFor(host: Host, record: AgentSessionRecord): Slot {
  let sessions = hosts.get(host.deps)
  if (!sessions) {
    sessions = new Map()
    hosts.set(host.deps, sessions)
  }
  let slot = sessions.get(record.sessionId)
  if (!slot) {
    slot = {
      journal: openAgentSessionJournal({
        database: host.deps.journalDatabase,
        identity: {
          sessionId: record.sessionId,
          workspaceId: record.location.workspaceId,
          hostId: record.location.executionHostId,
          agent: 'claude',
          providerHandle: null
        },
        keptWriter: true
      }),
      writes: Promise.resolve()
    }
    sessions.set(record.sessionId, slot)
  }
  return slot
}

export function recordBotCliTurn(
  host: Host,
  record: AgentSessionRecord,
  key: string | undefined,
  inputs: readonly { id: string; body: AgentJournalMessageItem }[]
): Promise<void> {
  if (
    record.kind !== 'cli' ||
    !record.cli ||
    record.cli.endedAt !== null ||
    !agentSessionLeaseAdmitsWriter(record.lease)
  ) {
    return Promise.reject(new Error('CLI turn has no live writer lease'))
  }
  const slot = slotFor(host, record)
  if (key && slot.turn?.key !== key) {
    slot.turn = { key, opener: inputs[0]?.id ?? 'unknown' }
  }
  const turn = slot.turn
  if (!turn) {
    return Promise.reject(new Error('CLI turn has no live prompt boundary'))
  }
  const fence = record.lease.runtimeFence
  const turnKey = `bot-cli-turn:${turn.key}`
  const turnItemId = agentJournalSubmissionKey(turnKey)
  const submissionId = (id: string) =>
    `bot-cli:${createHash('sha256').update(`${turn.key}:${id}`).digest('hex')}`
  // A failed write poisons later reads; an unreadable stamp must never regain owner authority.
  slot.writes = slot.writes.then(async () => {
    const current = host.deps.store.requireWritableRecord(record.sessionId)
    if (current.lease.runtimeFence !== fence || !agentSessionLeaseAdmitsWriter(current.lease)) {
      throw new Error('CLI turn writer was fenced')
    }
    const journal = await slot.journal
    for (const { id, body } of inputs) {
      const clientMessageId = submissionId(id)
      if ((await journal.reads.submission(clientMessageId))?.dispatchState === 'accepted') {
        continue
      }
      await journal.appendItem(
        { provider: 'orca', clientMessageId: turnKey },
        {
          kind: 'turn',
          turnId: turn.key,
          state: 'running',
          userItemId: agentJournalSubmissionKey(submissionId(turn.opener))
        },
        { fence, turnScope: { kind: 'thread' } }
      )
      await journal.appendSubmission({
        clientMessageId,
        body,
        fence,
        origin: body.typedBy ? 'client' : 'host',
        payloadFingerprint: agentSessionSendBodyFingerprint(record.sessionId, body)
      })
      await journal.prepareHandover({
        clientMessageId,
        body,
        fence,
        turnScope: { kind: 'turn', turnItemId }
      })
      await journal.resolveDispatch({
        clientMessageId,
        fence,
        state: 'accepted',
        providerIdentity: null
      })
    }
  })
  return slot.writes
}

export async function botCliJournalReads(host: Host, record: AgentSessionRecord) {
  // Only a recorded prompt boundary opens the journal; a read before one must not.
  const slot = hosts.get(host.deps)?.get(record.sessionId)
  if (!slot?.turn) {
    throw new Error('CLI turn has no live prompt boundary')
  }
  const reads = await afterCliWrites(slot, async () => (await slot.journal).reads)
  return {
    ...reads,
    operationWindow: (...args: Parameters<typeof reads.operationWindow>) =>
      afterCliWrites(slot, () => reads.operationWindow(...args))
  }
}

async function afterCliWrites<T>(slot: Slot, read: () => Promise<T>): Promise<T> {
  for (;;) {
    const writes = slot.writes
    await writes
    const result = await read()
    if (writes === slot.writes) {
      return result
    }
  }
}

export async function botCliOrChatJournalReads(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation'>,
  sessionId: string
) {
  const record = botSessionRecord(sessionId, host)
  return record?.kind === 'cli'
    ? botCliJournalReads(host, record)
    : (await host.conversation(sessionId)).journal.reads
}
