// @orca-isolated-worker -- Owns the session host and profile fixture.
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botHomeFixture } from './bot-home.test-fixture'
import { BOT_HOME_METHODS } from '../runtime/rpc/methods/bots-home'
import type { RpcContext } from '../runtime/rpc/core'
import { runWithActiveRpcCaller } from '../runtime/rpc/callers/active-call'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

let fixture: Awaited<ReturnType<typeof botHomeFixture>>
beforeEach(async () => {
  fixture = await botHomeFixture()
})
afterEach(async () => {
  await fixture?.close()
})
const switchHome = async (
  context = fixture.context,
  kind: 'chat' | 'cli' = 'cli',
  sessionId = kind === 'cli' ? fixture.sessionId : fixture.chatId
) => BOT_HOME_METHODS[0]!.handler({ botId: fixture.bot.id, home: { kind, sessionId } }, context)

it('lets only the owner mark an existing bot session as either Home kind', async () => {
  await switchHome()
  expect(fixture.bot.home).toEqual({ kind: 'cli', sessionId: fixture.sessionId })
  await switchHome(
    { ...fixture.context, caller: { kind: 'paired-device', deviceId: 'owner-phone' } },
    'chat'
  )
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: fixture.chatId })
  expect(fixture.bot.chatSessionId).toBe(fixture.chatId)
})

it('refuses every teammate tier when switching the bot Home', async () => {
  for (const workspaceTier of [undefined, true] as const) {
    const context: RpcContext = {
      ...fixture.context,
      caller: { kind: 'paired-device', deviceId: 'teammate' },
      callerScope: { kind: 'bot-share', botId: fixture.bot.id, workspaceTier, accountId: 'member' }
    }
    await expect(switchHome(context)).rejects.toThrow('Teammates cannot')
    expect(fixture.bot.home).toBeUndefined()
  }
})

it('refuses local and paired agent callers switching Home', async () => {
  for (const caller of [
    { kind: 'local-cli' },
    { kind: 'paired-device', deviceId: 'agent', agent: true }
  ] as const) {
    await expect(switchHome({ ...fixture.context, caller })).rejects.toThrow('Agent callers cannot')
    expect(fixture.bot.home).toBeUndefined()
  }
})

it('refuses bot session callers switching Home even through an owner context', async () => {
  await expect(
    runWithActiveRpcCaller({ kind: 'local-cli' }, () => switchHome(), fixture.sessionId)
  ).rejects.toThrow('Bot sessions cannot')
  expect(fixture.bot.home).toBeUndefined()
})

it('refuses a missing session and a false session kind without changing Home', async () => {
  await expect(switchHome(fixture.context, 'cli', 'missing')).rejects.toThrow('existing session')
  await expect(switchHome(fixture.context, 'cli', fixture.chatId)).rejects.toThrow(
    'existing session'
  )
  await expect(switchHome(fixture.context, 'chat', fixture.sessionId)).rejects.toThrow(
    'existing session'
  )
  expect(fixture.bot.home).toBeUndefined()
})

it('refuses foreign ended and remote CLI sessions as Home', async () => {
  const record = fixture.store.requireWritableRecord(fixture.sessionId)
  for (const change of [
    { location: { ...record.location, workspaceId: 'folder:another-bot' }, cli: record.cli! },
    { location: record.location, cli: { ...record.cli!, botId: 'another-bot' } },
    { location: record.location, cli: { ...record.cli!, endedAt: Date.now() } },
    { location: { ...record.location, executionHostId: 'ssh:fixture' as const }, cli: record.cli! }
  ]) {
    const sessionId = randomUUID()
    await fixture.store.founding.commit({
      sessionId,
      ...change,
      provider: 'claude',
      accountHome: record.accountHome,
      expectedFence: null,
      spawnToken: '',
      claimKeyId: 'home-fixture',
      handoffOperationId: null,
      probe: { outcome: 'reservation-unused' },
      operation: {
        callerKey: 'fixture',
        operationId: mintAgentSessionOperationId(Date.now()),
        fingerprint: sessionId
      },
      now: Date.now()
    })
    await expect(switchHome(fixture.context, 'cli', sessionId)).rejects.toThrow('existing session')
    expect(fixture.bot.home).toBeUndefined()
  }
})

it('keeps the previous Home when persisting a switch fails', async () => {
  await fixture.home('chat')
  vi.spyOn(fixture.profile, 'flushPendingOrThrowAsync').mockRejectedValueOnce(
    new Error('Home save failed')
  )
  await expect(switchHome()).rejects.toThrow('Home save failed')
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: fixture.chatId })
})
