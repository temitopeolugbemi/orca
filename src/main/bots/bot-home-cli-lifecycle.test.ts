// @orca-isolated-worker -- Real hook ingress, Home routing, mailbox reads and session commits.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../agent-hooks/server/testing/server.test-fixtures'
import { botCliMailboxFixture, settled } from './bot-cli-mailbox.test-fixture'
import { PANE_KEY, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { homeAsk, homeAutomation, homeConnector, ownerAsker } from './bot-home-senders.test-fixture'
import { switchBotHome } from './bot-home-routing'
import { readBotCliSessionStatus, recordBotCliPtyExit } from './bot-cli-session-status'
import * as daemon from './bot-cli-session-tools'
import * as identity from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import type { MobileNotificationEvent } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import { runtimeBotChats } from './bot-chat-session'
import { botCliStoredDelivery } from './bot-cli-home-delivery'
import {
  getQuestionTaker,
  mailTakerKey,
  sessionMailTaker
} from '../runtime/orchestration/db/messages/mail-taker'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let fixture: Awaited<ReturnType<typeof botCliMailboxFixture>>
let server: AgentHookServer
let events: MobileNotificationEvent[]
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliMailboxFixture({ initialPrompt: false })
  events = []
  fixture.runtime.onNotificationDispatched((event) => events.push(event))
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(fixture.root, 'hook-server') })
  server.setClaudePermissionHolds(fixture.runtime.terminalWorkerApprovals)
})
afterEach(async () => {
  server?.stop()
  vi.restoreAllMocks()
  await fixture?.close()
})

const notices = () =>
  events.filter(
    (event) => event.type === 'notification' && event.notificationId?.includes(':home-ended:')
  )
const cli = () => fixture.store.requireWritableRecord(fixture.sessionId).cli!
const home = () => runtimeBotChats(fixture.runtime).ensureHome(fixture.bot.id, 'owner')

async function hook(hookEventName: string, extra: Record<string, unknown> = {}) {
  const response = await postHookEvent(
    server,
    buildBody(
      {
        hook_event_name: hookEventName,
        session_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        cwd: fixture.root,
        ...extra
      },
      {
        paneKey: PANE_KEY,
        tabId: PANE_KEY.split(':')[0],
        worktreeId: 'folder:w1',
        agentProcess: JSON.stringify({ pid: 4242, platform: 'darwin', startTime: 'fixture-start' })
      }
    )
  )
  expect(response.status).toBe(204)
}

async function returnedToChat() {
  expect(await settled(home())).toBe(fixture.chatId)
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: fixture.chatId })
  expect(notices()).toMatchObject([
    { title: 'Reviewer: CLI Home ended', body: 'Home is back to Chat.' }
  ])
  expect(notices()).toHaveLength(1)
  expect(await settled(homeAutomation(fixture))).toMatchObject({ sessionId: fixture.chatId })
  expect(fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)).toEqual([])
}

async function exitReason(reason: string) {
  fixture.runtime.markPtyLivenessLive(PTY_ID)
  await hook('UserPromptSubmit', { prompt: 'Read Orca mail' })
  vi.spyOn(fixture.runtime, 'readLaunchedAgentForeground').mockResolvedValue('shell')
  await hook('SessionEnd', { reason })
  await settled(vi.waitFor(() => expect(cli().endedAt).toEqual(expect.any(Number))))
  await returnedToChat()
}

it('restores Chat once after a CLI Home process death and routes following mail there', async () => {
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await returnedToChat()
  await settled(recordBotCliPtyExit(PTY_ID, true))
  await settled(home())
  expect(notices()).toHaveLength(1)
})

it('restores Chat when a status read proves the CLI Home process is gone', async () => {
  vi.mocked(daemon.readBotCliDaemonStatus).mockResolvedValue({ state: 'gone' })
  expect(await settled(readBotCliSessionStatus(fixture.context, fixture.sessionId))).toMatchObject({
    live: false
  })
  await returnedToChat()
})

it('restores Chat when generic reconciliation proves the CLI Home process identity is dead', async () => {
  vi.mocked(identity.readProcessStartTimeMs).mockResolvedValue(2)
  expect(await settled(readBotCliSessionStatus(fixture.context, fixture.sessionId))).toMatchObject({
    live: false
  })
  expect(cli().endedAt).toEqual(expect.any(Number))
  await returnedToChat()
})

it('restores Chat for a prompt_input_exit SessionEnd under a live shell', async () => {
  await exitReason('prompt_input_exit')
  expect(fixture.runtime.getPtyLivenessVerdict(PTY_ID)?.status).toBe('live')
})

it('restores Chat for a logout SessionEnd under a live shell', async () => {
  await exitReason('logout')
})

it('restores Chat for an other SessionEnd under a live shell', async () => {
  await exitReason('other')
})

async function retainedHome(reason: string) {
  await hook('UserPromptSubmit', { prompt: 'Read Orca mail' })
  vi.spyOn(fixture.runtime, 'readLaunchedAgentForeground').mockResolvedValue('shell')
  await hook('SessionEnd', { reason })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await settled(homeAutomation(fixture))).toMatchObject({ sessionId: fixture.sessionId })
  expect(cli().endedAt).toBeNull()
  expect(fixture.bot.home).toEqual({ kind: 'cli', sessionId: fixture.sessionId })
  expect(notices()).toEqual([])
}

it('keeps the CLI Home for a clear SessionEnd', async () => {
  await retainedHome('clear')
})

it('keeps the CLI Home for a resume SessionEnd', async () => {
  await retainedHome('resume')
})

it('requires shell foreground proof before a marked SessionEnd ends the CLI Home', async () => {
  await hook('UserPromptSubmit', { prompt: 'Read Orca mail' })
  const foreground = vi.spyOn(fixture.runtime, 'readLaunchedAgentForeground')
  for (const value of ['agent', 'unknown'] as const) {
    foreground.mockResolvedValue(value)
    await hook('SessionEnd', { reason: 'logout' })
    await vi.advanceTimersByTimeAsync(10_000)
    await settled(home())
    expect(cli().endedAt).toBeNull()
    expect(notices()).toEqual([])
  }
})

it('confirms shell return after the SessionEnd hook finishes while Claude still leads', async () => {
  await hook('UserPromptSubmit', { prompt: 'Read Orca mail' })
  vi.spyOn(fixture.runtime, 'readLaunchedAgentForeground')
    .mockResolvedValueOnce('agent')
    .mockResolvedValue('shell')
  await hook('SessionEnd', { reason: 'logout' })
  await settled(
    vi.waitFor(() => expect(cli().endedAt).toEqual(expect.any(Number)), { timeout: 10_000 })
  )
  await returnedToChat()
})

it('discards an exit confirmation after a new Claude prompt arrives in the bot CLI pane', async () => {
  await hook('UserPromptSubmit', { prompt: 'First prompt' })
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<'shell'>()
  vi.spyOn(fixture.runtime, 'readLaunchedAgentForeground').mockImplementationOnce(() => {
    entered.resolve()
    return release.promise
  })
  await hook('SessionEnd', { reason: 'logout' })
  await settled(entered.promise)
  await hook('UserPromptSubmit', { prompt: 'New prompt' })
  release.resolve('shell')
  expect((await settled(fixture.read(fixture.message().id))).isError).not.toBe(true)
  expect(cli().endedAt).toBeNull()
  expect(notices()).toEqual([])
})

it('routes a delivery racing a committed CLI Home end to Chat', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.mocked(fixture.runtime.ensureStructuredAgentSessionHost).mockImplementationOnce(async () => {
    entered.resolve()
    await release.promise
  })
  const sending = homeAutomation(fixture)
  await entered.promise
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  release.resolve()
  await expect(settled(sending)).resolves.toMatchObject({ sessionId: fixture.chatId })
  expect(fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)).toEqual([])
  expect(notices()).toHaveLength(1)
})

it('holds new deliveries behind the CLI Home fallback save', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const save = fixture.profile.flushPendingOrThrowAsync!.bind(fixture.profile)
  vi.spyOn(fixture.profile, 'flushPendingOrThrowAsync').mockImplementationOnce(async () => {
    entered.resolve()
    await release.promise
    await save()
  })
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(entered.promise)
  expect(notices()).toEqual([])
  const sending = homeAutomation(fixture)
  release.resolve()
  expect(await settled(sending)).toMatchObject({ sessionId: fixture.chatId })
  expect(notices()).toHaveLength(1)
})

it('moves unread ended Home mail in order with sender stamps and acts-for while read mail stays', async () => {
  const connector = homeConnector(fixture)
  try {
    await connector.start()
    await connector.send()
    await homeAsk(fixture, 'question', 'msg_unread_request')
    await hook('UserPromptSubmit', { prompt: 'Read Orca mail' })
    const before = fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE).toReversed()
    const read = before[0]!
    expect((await settled(fixture.read(read.id))).isError).not.toBe(true)
    const request = fixture.db.getBotRequest('msg_unread_request')
    expect(request).toBeDefined()
    expect(JSON.parse(request!.record)).toMatchObject({ askers: [{ kind: 'owner' }] })
    const unread = before.slice(1)
    expect(botCliStoredDelivery(unread[0]!)?.asker).toMatchObject({
      userId: ownerAsker.userId,
      role: 'owner'
    })
    await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
    await settled(home())
    const moved = await settled(
      vi.waitFor(() => {
        const rows = fixture.db
          .getAllMessagesForHandle(`orca_session_id:${fixture.chatId}`)
          .toReversed()
        expect(rows).toEqual(
          unread.map((row) => ({
            ...row,
            to_handle: `orca_session_id:${fixture.chatId}`,
            delivered_at: expect.any(String),
            whole_offer_operation_id: expect.any(String),
            pointer_enter_pending: 0,
            pointer_pty_id: null,
            pointer_process_incarnation: null
          }))
        )
        return rows
      })
    )
    expect(moved.map((row) => row.id)).toEqual(unread.map((row) => row.id))
    expect(moved.map((row) => ({ sequence: row.sequence, from: row.from_handle }))).toEqual([
      { sequence: 2, from: 'orca:bot-home' },
      { sequence: 3, from: 'term_requester' }
    ])
    // Handing the moved question to Chat may already have made Chat its taker; the sender's record stays.
    const after = fixture.db.getBotRequest('msg_unread_request')
    expect({ ...after, taken_by: undefined, awaiting: undefined }).toEqual({
      ...request,
      taken_by: undefined,
      awaiting: undefined
    })
    expect([null, mailTakerKey(sessionMailTaker(fixture.chatId))]).toContain(
      getQuestionTaker(fixture.db, 'msg_unread_request')
    )
    expect(fixture.db.getMessageById(read.id)).toMatchObject({
      to_handle: TERMINAL_HANDLE,
      read: 1
    })
    expect(notices()).toHaveLength(1)
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('leaves delivered mail at a live CLI Home on a manual switch and routes only new deliveries', async () => {
  await homeAsk(fixture)
  const before = fixture.db.getMessageById('msg_home_ask')
  await switchBotHome(fixture.context, fixture.bot.id, { kind: 'chat', sessionId: fixture.chatId })
  expect(fixture.db.getMessageById('msg_home_ask')).toEqual(before)
  expect(await settled(homeAutomation(fixture))).toMatchObject({ sessionId: fixture.chatId })
  expect(fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE).map((row) => row.id)).toEqual([
    'msg_home_ask'
  ])
  expect(cli().endedAt).toBeNull()
  expect(notices()).toEqual([])
})

it('moves unread CLI mailbox rows even without in-memory Home delivery tracking', async () => {
  const message = fixture.message()
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(home())
  expect(fixture.db.getMessageById(message.id)).toMatchObject({
    id: message.id,
    from_handle: 'term_sender',
    to_handle: `orca_session_id:${fixture.chatId}`,
    read: 0
  })
  expect(notices()).toHaveLength(1)
})

it('leaves the current Home untouched when a different CLI session ends', async () => {
  await homeAsk(fixture)
  await switchBotHome(fixture.context, fixture.bot.id, { kind: 'chat', sessionId: fixture.chatId })
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  expect(await settled(home())).toBe(fixture.chatId)
  expect(fixture.db.getMessageById('msg_home_ask')?.to_handle).toBe(TERMINAL_HANDLE)
  expect(notices()).toEqual([])
})
