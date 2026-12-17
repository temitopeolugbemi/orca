// @orca-isolated-worker -- Owns the launched CLI session store and RPC caller scopes.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import { launchBotCliSession } from './bot-cli-session'
import { switchBotHome } from './bot-home-routing'
import { recordBotCliPtyExit } from './bot-cli-session-status'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { PTY_ID } from './bot-cli-input.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as host from './bot-structured-host'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../runtime/rpc/methods/bots'
import type { BotChatRow } from '../../shared/bots/bot-chat-row'
import type { BotRosterEntry } from '../../shared/bot-roster'
import { makeTestBot } from './bot.test-fixture'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const CHAT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const TEAM_CHAT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
let fixture: Awaited<ReturnType<typeof botCliSessionFixture>>
let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>>
let db: OrchestrationDb
let dispatcher: RpcDispatcher
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliSessionFixture({ homeStore: true })
  vi.spyOn(fixture.runtime, 'publishStructuredAgentSessionTab').mockResolvedValue()
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId: CHAT,
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:w1',
      workspaceKind: 'folder',
      wslDistro: null
    },
    hostDeps: { store: fixture.store }
  })
  setStructuredAgentSessionHost(rig.host)
  vi.mocked(host.requireStructuredHost).mockResolvedValue(rig.host)
  vi.mocked(host.requireStructuredHostUnlessShuttingDown).mockResolvedValue(rig.host)
  await attachChat(TEAM_CHAT)
  await fixture.runtime.bots.setHome(fixture.bot.id, 'owner', CHAT)
  fixture.bot.shares = [
    {
      kind: 'account',
      shareId: 'member-share',
      accountId: 'member',
      email: 'member@example.invalid',
      addedAt: 1,
      acceptedAt: 2,
      homeSessionId: TEAM_CHAT
    }
  ]
  db = new OrchestrationDb(':memory:')
  vi.spyOn(fixture.runtime, 'getOrchestrationDb').mockReturnValue(db)
  dispatcher = new RpcDispatcher({ runtime: fixture.runtime, methods: BOT_METHODS })
})
afterEach(async () => {
  fixture?.runtime.stopBotCliHomeLifecycle()
  vi.restoreAllMocks()
  await rig?.dispose()
  await fixture?.close()
  db?.close()
})

async function attachChat(sessionId: string) {
  const attached = hostTestAttachParams(null, {
    envelope: {
      sessionId,
      clientOperationId: hostTestOperationId(),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    agent: 'claude',
    provider: 'claude',
    providerHandle: {
      kind: 'claude',
      sessionId: `provider-${sessionId}`,
      leafUuid: null
    },
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:w1',
      workspaceKind: 'folder',
      wslDistro: null
    },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: fixture.accountHome }
  })
  expect(await rig.host.attach({ callerKey: 'listing-fixture' }, attached)).toMatchObject({
    ok: true
  })
}

type Caller = Parameters<RpcDispatcher['dispatch']>[1]
const owner = (): Caller => ({ caller: { kind: 'desktop' }, callerScope: { kind: 'owner' } })
const teammate = (workspaceTier?: true): Caller => ({
  caller: { kind: 'paired-device', deviceId: 'teammate' },
  callerScope: { kind: 'bot-share', botId: fixture.bot.id, accountId: 'member', workspaceTier }
})
async function call(method: string, params: Record<string, unknown>, caller = owner()) {
  const response = await dispatcher.dispatch(
    { id: 'listing', authToken: '', method, params },
    caller
  )
  expect(response.ok).toBe(true)
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  return response.result
}
async function rows(callerSessionId = CHAT, caller = owner(), all = false) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The dispatched bots.chats handler returns BotChatRow[]; RPC results are untyped.
  const result = (await call(
    'bots.chats',
    { botId: fixture.bot.id, callerSessionId, all },
    caller
  )) as { chats: BotChatRow[] }
  return result.chats
}
async function roster(callerSessionId = CHAT, caller = owner()) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The dispatched bots.roster handler returns BotRosterEntry[]; RPC results are untyped.
  const result = (await call('bots.roster', { callerSessionId }, caller)) as {
    bots: BotRosterEntry[]
  }
  return result.bots[0]!
}
async function cliHome() {
  const cli = await launchBotCliSession(fixture.context, fixture.bot.id)
  await switchBotHome(fixture.context, fixture.bot.id, { kind: 'cli', sessionId: cli.sessionId })
  return cli
}

it('lists the launched CLI Home and agrees with the owner roster current session', async () => {
  const cli = await cliHome()
  const listed = await rows(cli.sessionId)
  expect(listed).toHaveLength(3)
  expect(listed.find((row) => row.id === cli.sessionId)).toMatchObject({
    kind: 'cli',
    live: true,
    home: true,
    homeOf: 'owner',
    self: true,
    closed: false
  })
  expect(listed.find((row) => row.id === CHAT)).toMatchObject({
    kind: 'chat',
    home: false,
    self: false
  })
  expect(listed.find((row) => row.id === CHAT)?.homeOf).toBeUndefined()
  expect(listed.find((row) => row.id === TEAM_CHAT)).toMatchObject({
    home: true,
    homeOf: { accountId: 'member' }
  })
  expect((await roster(cli.sessionId)).chats).toEqual({
    count: 3,
    home: true,
    current: { home: true, title: null }
  })
  expect((await roster(CHAT)).chats?.current?.home).toBe(false)
})

it('lists the ended CLI Home after the lifecycle restores the chat Home', async () => {
  const cli = await cliHome()
  await recordBotCliPtyExit(cli.ptyId, true)
  await vi.waitFor(() => expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: CHAT }))
  expect((await rows(cli.sessionId)).find((row) => row.id === cli.sessionId)).toBeUndefined()
  const listed = await rows(cli.sessionId, owner(), true)
  expect(listed.find((row) => row.id === cli.sessionId)).toMatchObject({
    kind: 'cli',
    live: false,
    home: false,
    closed: true,
    reason: 'ended'
  })
  expect(listed.find((row) => row.id === cli.sessionId)?.homeOf).toBeUndefined()
  expect(listed.find((row) => row.id === CHAT)).toMatchObject({
    kind: 'chat',
    home: true,
    homeOf: 'owner'
  })
  expect((await roster(cli.sessionId)).chats).toEqual({ count: 2, home: true })
  expect((await roster(CHAT)).chats?.current?.home).toBe(true)
})

it('preserves the legacy chat rows and Home flags without a kinded Home', async () => {
  expect(fixture.bot.home).toBeUndefined()
  const before = await rows()
  expect(before.find((row) => row.id === CHAT)).toMatchObject({
    kind: 'chat',
    home: true,
    homeOf: 'owner',
    self: true
  })
  const cli = await launchBotCliSession(fixture.context, fixture.bot.id)
  const listed = await rows()
  expect(listed.filter((row) => row.kind === 'chat')).toEqual(before)
  expect(listed.find((row) => row.id === cli.sessionId)).toMatchObject({
    kind: 'cli',
    live: true,
    home: false
  })
  expect((await roster()).chats?.current?.home).toBe(true)
})

it('lists a launched CLI session as ended when its lease no longer admits a writer', async () => {
  const cli = await launchBotCliSession(fixture.context, fixture.bot.id)
  const record = fixture.store.requireWritableRecord(cli.sessionId)
  await fixture.store.evictProvenDeadOwner({
    sessionId: cli.sessionId,
    expectedFence: record.lease.runtimeFence,
    probe: { outcome: 'exit-observed' },
    now: record.updatedAt + 1
  })
  expect(fixture.store.requireWritableRecord(cli.sessionId).cli?.endedAt).toBeNull()
  expect((await rows()).find((row) => row.id === cli.sessionId)).toBeUndefined()
  expect((await rows(CHAT, owner(), true)).find((row) => row.id === cli.sessionId)).toMatchObject({
    kind: 'cli',
    live: false,
    closed: true,
    reason: 'ended'
  })
})

it('keeps teammate chat and roster listings unchanged while the owner switches Home kinds', async () => {
  const tiers = [undefined, true] as const
  const before = await Promise.all(
    tiers.map(async (tier) => ({
      rows: await rows(CHAT, teammate(tier)),
      roster: await roster(CHAT, teammate(tier))
    }))
  )
  const cli = await cliHome()
  for (const [index, tier] of tiers.entries()) {
    expect(await rows(cli.sessionId, teammate(tier))).toEqual(before[index]!.rows)
    expect(await roster(cli.sessionId, teammate(tier))).toEqual(before[index]!.roster)
    expect(before[index]!.rows).toHaveLength(2)
    expect(before[index]!.rows.find((row) => row.id === CHAT)).toMatchObject({
      home: true,
      homeOf: 'owner'
    })
    expect(before[index]!.rows.find((row) => row.id === TEAM_CHAT)).toMatchObject({
      home: true,
      homeOf: { accountId: 'member' }
    })
  }
})

it('keeps CLI rows private from agent callers of the owner listings', async () => {
  const before = await rows(CHAT, { caller: { kind: 'local-cli' }, callerScope: { kind: 'owner' } })
  const cli = await cliHome()
  const agent: Caller = { caller: { kind: 'local-cli' }, callerScope: { kind: 'owner' } }
  expect(await rows(CHAT, agent)).toEqual(before)
  expect((await roster(cli.sessionId, agent)).chats).toEqual({ count: 2, home: true })
})

it('lists only this bots CLI records and marks only its selected CLI Home', async () => {
  const home = await cliHome()
  const side = await launchBotCliSession(fixture.context, fixture.bot.id)
  const other = makeTestBot({ id: 'other-bot', agent: 'claude' })
  vi.mocked(fixture.runtime.bots.list).mockReturnValue([fixture.bot, other])
  const foreign = await launchBotCliSession(fixture.context, other.id)
  const listed = await rows()
  expect(
    listed
      .filter((row) => row.kind === 'cli')
      .map((row) => row.id)
      .sort()
  ).toEqual([home.sessionId, side.sessionId].sort())
  expect(listed.some((row) => row.id === foreign.sessionId)).toBe(false)
  expect(listed.filter((row) => row.homeOf === 'owner').map((row) => row.id)).toEqual([
    home.sessionId
  ])
  expect(listed.find((row) => row.id === side.sessionId)).toMatchObject({ live: true, home: false })
})

it('marks the selected chat Home without reusing the legacy owner pointer', async () => {
  const sideChat = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  await attachChat(sideChat)
  await cliHome()
  await switchBotHome(fixture.context, fixture.bot.id, { kind: 'chat', sessionId: sideChat })
  expect(fixture.bot.chatSessionId).toBe(CHAT)
  const listed = await rows(sideChat)
  expect(listed.filter((row) => row.homeOf === 'owner').map((row) => row.id)).toEqual([sideChat])
  expect(listed.find((row) => row.id === CHAT)).toMatchObject({ home: false })
  expect(listed.find((row) => row.id === TEAM_CHAT)).toMatchObject({
    homeOf: { accountId: 'member' }
  })
  expect((await roster(sideChat)).chats?.current).toEqual({ home: true, title: null })
})
