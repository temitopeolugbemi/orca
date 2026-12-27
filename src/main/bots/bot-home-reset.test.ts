// @orca-isolated-worker -- Owns the real session store, Home lifecycle and RPC dispatcher.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botHomeFixture } from './bot-home.test-fixture'
import { settled } from './bot-cli-mailbox.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { PTY_ID } from './bot-cli-input.test-fixture'
import { runtimeBotChats } from './bot-chat-session'
import { homeAutomation } from './bot-home-senders.test-fixture'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../runtime/rpc/methods/bots'
import { HOST_TEST_NOW } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let fixture: Awaited<ReturnType<typeof botHomeFixture>>
let dispatcher: RpcDispatcher
beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(HOST_TEST_NOW)
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botHomeFixture()
  await fixture.liveLease()
  await fixture.home('cli')
  vi.spyOn(fixture.runtime, 'publishStructuredAgentSessionTab').mockResolvedValue()
  vi.spyOn(fixture.runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      runtimeKind: 'native',
      agent: 'claude',
      provider: 'claude',
      location: {
        executionHostId: 'local',
        workspaceId: 'folder:w1',
        workspaceKind: 'folder',
        wslDistro: null
      },
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: fixture.root },
      hostLaunchDirectory: fixture.root,
      launchEnv: {},
      launchArgs: []
    })
  )
  dispatcher = new RpcDispatcher({ runtime: fixture.runtime, methods: BOT_METHODS })
})
afterEach(async () => {
  fixture?.runtime.stopBotCliHomeLifecycle()
  vi.restoreAllMocks()
  await fixture?.close()
})

async function reset() {
  const response = await settled(
    dispatcher.dispatch(
      {
        id: 'reset-home',
        authToken: '',
        method: 'bots.chat.reset',
        params: { botId: fixture.bot.id }
      },
      { caller: { kind: 'desktop' }, callerScope: { kind: 'owner' } }
    )
  )
  if (!response.ok) {
    throw new Error(`${response.error.message}: ${JSON.stringify(response.error.data)}`)
  }
  const result = response.result
  if (
    !result ||
    typeof result !== 'object' ||
    !('sessionId' in result) ||
    typeof result.sessionId !== 'string'
  ) {
    throw new Error('Reset did not return a session id')
  }
  return result.sessionId
}

it('routes new mail to the new Chat after an ended CLI Home reverts and resets', async () => {
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  expect(await settled(runtimeBotChats(fixture.runtime).ensureHome(fixture.bot.id, 'owner'))).toBe(
    fixture.chatId
  )
  const next = await reset()
  expect(next).not.toBe(fixture.chatId)
  expect(await settled(homeAutomation(fixture))).toMatchObject({ sessionId: next })
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: next })
  expect(fixture.store.getConversation(next)).not.toBeNull()
})

it('makes the new Chat Home while leaving the former CLI Home live', async () => {
  const next = await reset()
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: next })
  expect(fixture.bot.chatSessionId).toBe(next)
  expect(fixture.store.requireWritableRecord(fixture.sessionId).cli?.endedAt).toBeNull()
  expect(await settled(homeAutomation(fixture))).toMatchObject({ sessionId: next })
})

it('keeps both old Home pointers when the new Chat save fails', async () => {
  vi.spyOn(fixture.profile, 'flushPendingOrThrowAsync').mockRejectedValueOnce(
    new Error('Home save failed')
  )
  await expect(reset()).rejects.toThrow('Home save failed')
  expect(fixture.bot.chatSessionId).toBe(fixture.chatId)
  expect(fixture.bot.home).toEqual({ kind: 'cli', sessionId: fixture.sessionId })
  expect(fixture.store.requireWritableRecord(fixture.sessionId).cli?.endedAt).toBeNull()
})

it('holds Home deliveries behind the new Chat save', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.spyOn(fixture.profile, 'flushPendingOrThrowAsync').mockImplementationOnce(async () => {
    entered.resolve()
    await release.promise
  })
  const replacing = reset()
  const failed = expect(replacing).rejects.toThrow('Home save failed')
  await settled(entered.promise)
  const sending = homeAutomation(fixture)
  await settled(vi.advanceTimersByTimeAsync(1))
  release.reject(new Error('Home save failed'))
  await failed
  expect(await settled(sending)).toMatchObject({ sessionId: fixture.sessionId })
})

it('keeps both new Home pointers and routes later mail when replacement naming fails', async () => {
  vi.spyOn(fixture.rig.host, 'setUserConversationName').mockRejectedValueOnce(
    new Error('Home preparation failed')
  )
  await expect(reset()).rejects.toThrow('Home preparation failed')
  const next = fixture.bot.chatSessionId
  expect(next).not.toBe(fixture.chatId)
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: next })
  expect(fixture.store.getConversation(next ?? '')).not.toBeNull()
  expect(fixture.store.requireWritableRecord(fixture.sessionId).cli?.endedAt).toBeNull()
  expect(await settled(homeAutomation(fixture))).toMatchObject({ sessionId: next })
})

it('keeps both old Home pointers when replacement Chat creation fails', async () => {
  vi.spyOn(fixture.runtime, 'resolveStructuredAgentSessionCreateIntent').mockRejectedValueOnce(
    new Error('Home creation failed')
  )
  await expect(reset()).rejects.toThrow('structured_agent_session_unsupported')
  expect(fixture.bot.chatSessionId).toBe(fixture.chatId)
  expect(fixture.bot.home).toEqual({ kind: 'cli', sessionId: fixture.sessionId })
  expect(fixture.store.requireWritableRecord(fixture.sessionId).cli?.endedAt).toBeNull()
  expect(await settled(homeAutomation(fixture))).toMatchObject({ sessionId: fixture.sessionId })
})

it('keeps both new Home pointers and routes later mail when showing the replacement fails', async () => {
  const rename = fixture.rig.host.setUserConversationName.bind(fixture.rig.host)
  vi.spyOn(fixture.rig.host, 'setUserConversationName').mockImplementationOnce(async (...args) => {
    const result = await rename(...args)
    await fixture.rig.host.setSessionTabVisibility(args[0], false)
    vi.spyOn(fixture.runtime, 'publishStructuredAgentSessionTab').mockRejectedValueOnce(
      new Error('Home show failed')
    )
    return result
  })
  await expect(reset()).rejects.toThrow('Home show failed')
  const next = fixture.bot.chatSessionId
  expect(next).not.toBe(fixture.chatId)
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: next })
  expect(await settled(homeAutomation(fixture))).toMatchObject({ sessionId: next })
})

it('holds Home deliveries until replacement naming finishes after saving both pointers', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.spyOn(fixture.rig.host, 'setUserConversationName').mockImplementationOnce(async () => {
    entered.resolve()
    await release.promise
    return null
  })
  const replacing = reset()
  const failed = expect(replacing).rejects.toThrow('Home preparation failed')
  await settled(entered.promise)
  const next = fixture.bot.chatSessionId
  const selecting = runtimeBotChats(fixture.runtime).ensureHome(fixture.bot.id, 'owner')
  const sending = homeAutomation(fixture)
  let delivered = false
  let selected = false
  void sending.then(() => (delivered = true))
  void selecting.then(() => (selected = true))
  await settled(vi.advanceTimersByTimeAsync(1))
  const deliveredDuringReset = delivered
  const selectedDuringReset = selected
  release.reject(new Error('Home preparation failed'))
  await failed
  const sent = await settled(sending)
  const selectedHome = await settled(selecting)
  expect(selectedDuringReset).toBe(false)
  expect(deliveredDuringReset).toBe(false)
  expect(next).not.toBe(fixture.chatId)
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: next })
  expect(sent).toMatchObject({ sessionId: next })
  expect(selectedHome).toBe(next)
})
