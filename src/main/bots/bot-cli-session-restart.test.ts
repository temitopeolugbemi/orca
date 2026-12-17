// @orca-isolated-worker -- This suite owns a temporary session database.
import { access } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import { launchBotCliSession } from './bot-cli-session'
import { readBotCliSessionStatus } from './bot-cli-session-status'
import { botOfToken } from './bot-of-caller'
import * as processIdentity from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { resolveStructuredSessionRecovery } from '../native-chat/agent-session-wire/recovery/structured-agent-session-recovery-resolution'
import { OrchestrationRequestEvidence } from '../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { ORCHESTRATION_CALLER_METHODS } from '../runtime/rpc/methods/orchestration/caller-show'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { writeBotToolServers } from './bot-tools-file'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { switchBotHome } from './bot-home-routing'
import { runtimeBotChats } from './bot-chat-session'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { PTY_ID } from './bot-cli-input.test-fixture'

let fixture: Awaited<ReturnType<typeof botCliSessionFixture>>
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliSessionFixture()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fixture?.close()
})

async function callerShow(env: Record<string, string>) {
  const db = new OrchestrationDb(':memory:')
  vi.spyOn(fixture.runtime, 'getOrchestrationDb').mockReturnValue(db)
  try {
    const dispatcher = new RpcDispatcher({
      runtime: fixture.runtime,
      methods: ORCHESTRATION_CALLER_METHODS
    })
    const envelope = new OrchestrationRequestEvidence(env).envelopeFor('orchestration.callerShow', {
      remote: false,
      mutation: false,
      requestId: undefined
    })
    return await dispatcher.dispatch(
      { id: 'restart-caller', authToken: '', method: 'orchestration.callerShow', ...envelope },
      {
        caller: { kind: 'local-cli' },
        callerScope: { kind: 'owner' }
      }
    )
  } finally {
    db.close()
  }
}

it('routes new Home mail to the adopted CLI session after a runtime restart', async () => {
  await fixture.close()
  fixture = await botCliSessionFixture({ homeStore: true })
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  await switchBotHome(fixture.context, fixture.bot.id, {
    kind: 'cli',
    sessionId: launched.sessionId
  })
  const before = fixture.runtime
  const restart = await fixture.restart({ runtime: true })
  expect(fixture.runtime).not.toBe(before)
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(launched.sessionId)).toMatchObject({
    lease: { claimStatus: 'live', unreconciled: false },
    cli: { endedAt: null }
  })
  const db = new OrchestrationDb(':memory:')
  vi.spyOn(fixture.runtime, 'getOrchestrationDb').mockReturnValue(db)
  try {
    await expect(
      runtimeBotChats(fixture.runtime).sendToChat(fixture.bot.id, 'owner', 'Mail after restart')
    ).resolves.toMatchObject({ sessionId: launched.sessionId })
    expect(fixture.bot.home).toEqual({ kind: 'cli', sessionId: launched.sessionId })
    expect(db.getAllMessagesForHandle(launched.terminal)).toMatchObject([
      { from_handle: 'orca:bot-home', body: 'Mail after restart', read: 0 }
    ])
    expect(db.getAllMessagesForHandle(`orca_session_id:${fixture.bot.chatSessionId}`)).toEqual([])
  } finally {
    db.close()
  }
})

it('restores tools lease and caller identity for a surviving CLI process', async () => {
  await writeBotToolServers(fixture.folder, [
    { name: 'saved-tool', url: 'https://example.invalid/mcp', credential: 'fixture-secret-id' }
  ])
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const env = fixture.launches[0]!.env
  expect(fixture.launches[0]!.args.join(' ')).toContain(
    'http://127.0.0.1:4100/bot-tools/fixture-secret-id/mcp'
  )
  const before = fixture.store.getRecord(launched.sessionId)!
  const restart = await fixture.restart()
  expect(fixture.store.getRecord(launched.sessionId)!.lease.unreconciled).toBe(true)
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(launched.sessionId)).toMatchObject({
    lease: {
      runtimeFence: before.lease.runtimeFence,
      claimStatus: 'live',
      unreconciled: false,
      handoffStage: null,
      ownerProcess: before.lease.ownerProcess
    },
    cli: { endedAt: null }
  })
  fixture.runtime.markPtyLivenessUnverifiable(launched.ptyId, 'App inventory has not restored')
  expect(botOfToken(fixture.runtime, env.ORCA_BOT_TOOLS_TOKEN, undefined)).toEqual({
    kind: 'bot',
    bot: fixture.bot
  })
  await expect(callerShow(env)).resolves.toMatchObject({
    ok: true,
    result: { caller: { orcaSessionId: `orca_session_id:${launched.sessionId}`, live: true } }
  })
  await expect(readBotCliSessionStatus(fixture.context, launched.sessionId)).resolves.toMatchObject(
    { live: true, lease: 'live' }
  )
})

it('ends a CLI session and revokes its grant when the PTY exited during restart', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const env = fixture.launches[0]!.env
  await fixture.exitPty(launched.ptyId)
  const restart = await fixture.restart()
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(launched.sessionId)).toMatchObject({
    lease: { claimStatus: 'released' },
    cli: { endedAt: expect.any(Number) }
  })
  expect(fixture.front.kept.size).toBe(0)
  expect(fixture.grants.of(env.ORCA_BOT_TOOLS_TOKEN!)).toBeUndefined()
  await expect(callerShow(env)).resolves.toMatchObject({ ok: false })
  await expect(readBotCliSessionStatus(fixture.context, launched.sessionId)).resolves.toMatchObject(
    { live: false, lease: 'released' }
  )
  await expect(
    access(join(fixture.root, 'bot-cli-prompts', `${launched.sessionId}.md`))
  ).rejects.toThrow()
})

it('rejects a reused CLI PID even when its start time differs by one millisecond', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const token = fixture.launches[0]!.env.ORCA_BOT_TOOLS_TOKEN!
  const restart = await fixture.restart()
  vi.spyOn(processIdentity, 'readProcessStartTimeMs').mockResolvedValue(1796590000001)
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(launched.sessionId)).toMatchObject({
    lease: { claimStatus: 'released', ownerProcess: null },
    cli: { endedAt: expect.any(Number) }
  })
  expect(fixture.front.kept.size).toBe(0)
  expect(fixture.grants.of(token)).toBeUndefined()
})

it('proves a reserved CLI launch from its daemon receipt after a lost spawn reply', async () => {
  const spawn = fixture.runtime.createTerminal.bind(fixture.runtime)
  vi.spyOn(fixture.runtime, 'createTerminal').mockImplementationOnce(async (...args) => {
    await spawn(...args)
    throw new Error('Spawn reply lost')
  })
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'Spawn reply lost'
  )
  const [before] = fixture.store.listRecords()
  expect(before!.lease).toMatchObject({ claimStatus: 'reserved', ownerProcess: null })
  const restart = await fixture.restart()
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(before!.sessionId)!.lease).toMatchObject({
    claimStatus: 'live',
    runtimeFence: before!.lease.runtimeFence,
    ownerProcess: {
      pid: 43121,
      processStartTimeMs: 1796590000000,
      spawnToken: before!.lease.reservedSpawnToken
    }
  })
})

it('releases a reserved CLI launch only after the daemon proves it never spawned', async () => {
  vi.spyOn(fixture.runtime, 'createTerminal').mockImplementationOnce(async (_worktree, options) => {
    options?.onPtySpawnDispatched?.()
    throw new Error('Dispatch unconfirmed')
  })
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'Dispatch unconfirmed'
  )
  const [before] = fixture.store.listRecords()
  const restart = await fixture.restart()
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(before!.sessionId)).toMatchObject({
    lease: { claimStatus: 'released' },
    cli: { endedAt: expect.any(Number) }
  })
})

it('retains an unconfirmed CLI reservation and never applies native transport recovery', async () => {
  vi.spyOn(fixture.keeper, 'started').mockRejectedValueOnce(new Error('Publication unconfirmed'))
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'Publication unconfirmed'
  )
  const [before] = fixture.store.listRecords()
  const restart = await fixture.restart()
  expect(await restart()).toBeNull()
  const stop = vi.fn()
  await expect(
    resolveStructuredSessionRecovery(
      {
        store: fixture.store,
        now: Date.now,
        stopOwnerProcess: stop,
        probeRecord: async () => ({
          outcome: 'identity-matched',
          matchedOn: ['process-start-time']
        })
      },
      before!.sessionId
    )
  ).resolves.toBe('unresolved')
  expect(stop).not.toHaveBeenCalled()
  expect(fixture.store.getRecord(before!.sessionId)).toMatchObject({
    lease: { claimStatus: 'reserved', handoffStage: 'recovering' },
    cli: { endedAt: null }
  })
  expect(fixture.front.kept.size).toBe(1)
  await fixture.exitPty(before!.cli!.ptyId)
  await expect(readBotCliSessionStatus(fixture.context, before!.sessionId)).resolves.toMatchObject({
    live: false,
    lease: 'released'
  })
})

it('keeps a CLI lease unresolved when process start time cannot be read', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const restart = await fixture.restart()
  vi.spyOn(processIdentity, 'readProcessStartTimeMs').mockResolvedValue(null)
  expect(await restart()).toBeNull()
  await expect(
    resolveStructuredSessionRecovery(
      {
        store: fixture.store,
        now: Date.now,
        stopOwnerProcess: () => {},
        delay: async () => {},
        probeRecord: async () => ({
          outcome: 'identity-matched',
          matchedOn: ['process-start-time']
        })
      },
      launched.sessionId
    )
  ).resolves.toBe('unresolved')
  expect(fixture.store.getRecord(launched.sessionId)).toMatchObject({
    lease: { claimStatus: 'live', handoffStage: 'recovering' },
    cli: { endedAt: null }
  })
  await expect(callerShow(fixture.launches[0]!.env)).resolves.toMatchObject({ ok: false })
})

it('revokes only the ended CLI grant while another session of the bot survives', async () => {
  const first = await launchBotCliSession(fixture.context, fixture.bot.id)
  await launchBotCliSession(fixture.context, fixture.bot.id)
  const [one, two] = fixture.launches.map((launch) => launch.env.ORCA_BOT_TOOLS_TOKEN!)
  expect(one).not.toBe(two)
  const restart = await fixture.restart()
  expect(await restart()).toBeNull()
  await fixture.exitPty(first.ptyId)
  expect(fixture.grants.of(one!)).toBeUndefined()
  expect(fixture.grants.of(two!)).toMatchObject({ owner: fixture.bot.id })
})

it('does not adopt a CLI process that exits during start time verification', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const restart = await fixture.restart()
  vi.spyOn(processIdentity, 'readProcessStartTimeMs').mockImplementationOnce(async () => {
    await fixture.exitPty(launched.ptyId)
    return 1796590000000
  })
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(launched.sessionId)).toMatchObject({
    lease: { claimStatus: 'released' },
    cli: { endedAt: expect.any(Number) }
  })
})

it('keeps a pending CLI grant when reconnect inventory precedes daemon admission', async () => {
  const spawn = fixture.runtime.createTerminal.bind(fixture.runtime)
  vi.spyOn(fixture.runtime, 'createTerminal').mockImplementationOnce(async (...args) => {
    fixture.grants.adopt(fixture.client, fixture.front.kept.list())
    return spawn(...args)
  })
  await launchBotCliSession(fixture.context, fixture.bot.id)
  expect(fixture.grants.of(fixture.launches[0]!.env.ORCA_BOT_TOOLS_TOKEN!)).toMatchObject({
    owner: fixture.bot.id
  })
})

it('rejects absence reported by a replacement daemon during reconciliation', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const restart = await fixture.restart()
  const identity = fixture.client.getDaemonIdentity()!
  vi.spyOn(fixture.client, 'getDaemonIdentity')
    .mockReturnValue({ ...identity, launchNonce: 'replacement-daemon' })
    .mockReturnValueOnce(identity)
  vi.spyOn(fixture.keeper, 'status').mockReturnValue({ state: 'gone' })
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(launched.sessionId)).toMatchObject({
    lease: { claimStatus: 'live', handoffStage: 'recovering' },
    cli: { endedAt: null }
  })
})

it('records the end of a CLI launch interrupted before reserving its lease', async () => {
  const sessionId = randomUUID()
  const now = 1_796_590_000_000
  await fixture.store.founding.commit({
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder:w1',
      workspaceKind: 'folder'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: fixture.accountHome },
    cli: {
      daemonInstance: 'fixture-daemon',
      botId: fixture.bot.id,
      ptyId: 'unstarted-pty',
      terminal: 'term_unstarted',
      paneKey: 'unstarted:leaf',
      startedAt: now,
      endedAt: null
    },
    expectedFence: null,
    spawnToken: '',
    claimKeyId: 'cli-test',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'New CLI session' },
    hostTab: false,
    operation: {
      callerKey: `bot-cli:${fixture.bot.id}`,
      operationId: mintAgentSessionOperationId(now),
      fingerprint: sessionId
    },
    now
  })
  const restart = await fixture.restart()
  expect(await restart()).toBeNull()
  expect(fixture.store.getRecord(sessionId)).toMatchObject({
    lease: { claimStatus: 'released' },
    cli: { endedAt: expect.any(Number) }
  })
})
