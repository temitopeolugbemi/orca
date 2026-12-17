// @orca-isolated-worker -- Real Slack routing, hook ingress, Home fallback and journal recovery.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../agent-hooks/server/testing/server.test-fixtures'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { botCliConnectorFixture } from './bot-cli-connector.test-fixture'
import { settled } from './bot-cli-mailbox.test-fixture'
import { PANE_KEY, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { botCliStoredDelivery } from './bot-cli-home-delivery'
import { watchBotCliHomeEnds } from './bot-cli-home-lifecycle'
import { switchBotHome } from './bot-home-routing'
import { CONNECTOR_KEY } from './bot-home-senders.test-fixture'
import { botCliJournalReads } from './bot-cli-turn-journal'
import { HOST_TEST_THREAD } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { botCliRepliesStaying } from './bot-cli-connector-handover'
import { JournalSqlConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-sql-connector-replies'

let fixture: Awaited<ReturnType<typeof botCliConnectorFixture>>
let server: AgentHookServer
let stopHome: (() => void) | undefined

beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliConnectorFixture({ initialPrompt: false })
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(fixture.root, 'hook-server') })
  server.setClaudePermissionHolds(fixture.runtime.terminalWorkerApprovals)
})

afterEach(async () => {
  stopHome?.()
  stopHome = undefined
  server?.stop()
  vi.restoreAllMocks()
  await fixture?.close()
})

async function openPointer() {
  const id = await fixture.deliver('slack-head', CONNECTOR_KEY, [
    {
      kind: 'send',
      deliveryId: 'slack-carried',
      conversation: CONNECTOR_KEY,
      expiresAt: 1_800_000_000_000,
      text: 'One more detail'
    }
  ])
  await settled(
    vi.waitFor(() =>
      expect(fixture.write.mock.calls.some(([, text]) => text.includes(id))).toBe(true)
    )
  )
  const response = await postHookEvent(
    server,
    buildBody(
      {
        session_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        cwd: fixture.root,
        hook_event_name: 'UserPromptSubmit',
        prompt_id: '11111111-1111-4111-8111-111111111111',
        prompt: `Orca mail: use mcp__orca__read_message with messageId for each: ${id}.`
      },
      { paneKey: PANE_KEY, tabId: PANE_KEY.split(':')[0], worktreeId: 'folder:w1' }
    )
  )
  expect(response.status).toBe(204)
  await settled(
    botCliJournalReads(fixture.host, fixture.store.requireWritableRecord(fixture.sessionId))
  )
  expect((await fixture.rows()).map((row) => row.deliveryId).sort()).toEqual([
    'slack-carried',
    'slack-head'
  ])
  expect(fixture.db.getMessageById(id)).toMatchObject({ read: 0, to_handle: TERMINAL_HANDLE })
  return id
}

async function chatAnswer(id: string) {
  await settled(vi.waitFor(() => expect(fixture.bot.home?.kind).toBe('chat')))
  await settled(vi.waitFor(() => expect(fixture.rig.dispatch.mock.calls).toHaveLength(1)))
  const [sent] = fixture.rig.dispatch.mock.calls[0]!
  const stored = botCliStoredDelivery(fixture.db.getMessageById(id)!)!
  expect(sent.body.asker).toEqual(stored.asker)
  expect(sent.body.connectorDelivery).toEqual(stored.connectorDelivery)
  expect(fixture.db.getMessageById(id)?.from_handle).toBe('orca:bot-home')
  const rows = await settled(fixture.journal.read(fixture.chatId))
  expect(rows.map((row) => row.deliveryId).sort()).toEqual(['slack-carried', 'slack-head'])
  expect(rows.every((row) => !row.fill)).toBe(true)
  expect(await fixture.rows()).toEqual([])
  expect(fixture.posted).toEqual([])
  const translator = createClaudeJournalTranslator({ sink: fixture.rig.providerEvents() })
  const frame = (message: Record<string, unknown>, startsTurn?: true) =>
    translator.handle({
      type: 'message',
      sessionId: fixture.chatId,
      clientMessageId: sent.clientMessageId,
      observedAt: 1_800_000_000_000,
      ...(startsTurn ? { startsTurn } : {}),
      message: { session_id: HOST_TEST_THREAD, parent_tool_use_id: null, ...message }
    })
  frame(
    {
      type: 'user',
      uuid: sent.clientMessageId,
      message: { role: 'user', content: sent.body.blocks }
    },
    true
  )
  frame({
    type: 'assistant',
    uuid: 'chat-answer',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'Chat answered the whole request.' }]
    }
  })
  frame({
    type: 'result',
    subtype: 'success',
    uuid: 'chat-result',
    is_error: false,
    result: 'Chat answered the whole request.'
  })
  await settled(fixture.host.flushStreamedEvents(fixture.chatId))
  await fixture.restartRecovery()
  await settled(vi.waitFor(() => expect(fixture.posted).toHaveLength(1)))
  expect(fixture.posted).toEqual([
    {
      kind: 'reply',
      conversation: CONNECTOR_KEY,
      deliveryIds: ['slack-head', 'slack-carried'],
      answerDeliveryId: 'slack-head',
      outcome: 'answered',
      prose: 'Chat answered the whole request.'
    }
  ])
  expect(
    (await settled(fixture.journal.read(fixture.chatId))).every(
      (row) => row.fill?.outcome === 'answered'
    )
  ).toBe(true)
  await fixture.flush()
  expect(fixture.posted).toHaveLength(1)
}

it('hands unread Slack mail to Chat when recovery runs before Home revert', async () => {
  const id = await openPointer()
  fixture.runtime.stopBotCliHomeLifecycle()
  const before = fixture.recoveries
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(vi.waitFor(() => expect(fixture.recoveries).toBeGreaterThan(before)))
  expect((await fixture.rows()).every((row) => !row.fill)).toBe(true)
  expect(fixture.posted).toEqual([])
  stopHome = watchBotCliHomeEnds(fixture.runtime)
  await chatAnswer(id)
})

it('hands unread Slack mail to Chat when Home revert runs before recovery', async () => {
  const id = await openPointer()
  fixture.stopRecovery()
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(vi.waitFor(() => expect(fixture.bot.home?.kind).toBe('chat')))
  await fixture.restartRecovery()
  await chatAnswer(id)
})

it('hands unread Slack mail to Chat with both end listeners active', async () => {
  const id = await openPointer()
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await chatAnswer(id)
})

it('waits for the journal hand-over before moving mail or saving the Chat Home', async () => {
  const id = await openPointer()
  const release = Promise.withResolvers<void>()
  const blocked = fixture.host.deps.journalDatabase.serialize(
    'journal.connector-replies',
    () => release.promise
  )
  const handover = vi.spyOn(JournalSqlConnectorReplies.prototype, 'handover')
  try {
    await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
    await settled(vi.waitFor(() => expect(handover).toHaveBeenCalled()))
    expect(fixture.bot.home).toEqual({ kind: 'cli', sessionId: fixture.sessionId })
    expect(fixture.db.getMessageById(id)?.to_handle).toBe(TERMINAL_HANDLE)
    expect(fixture.rig.dispatch.mock.calls).toHaveLength(0)
    expect(fixture.posted).toEqual([])
  } finally {
    handover.mockRestore()
    release.resolve()
    await settled(blocked)
  }
  await chatAnswer(id)
})

it('leaves moved Slack mail alone when recovery holds a stale CLI row snapshot', async () => {
  const id = await openPointer()
  const before = await fixture.rows()
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(vi.waitFor(() => expect(fixture.bot.home?.kind).toBe('chat')))
  expect(fixture.db.getMessageById(id)?.to_handle).toBe(`orca_session_id:${fixture.chatId}`)
  expect(
    botCliRepliesStaying(
      fixture.db,
      fixture.store.requireWritableRecord(fixture.sessionId),
      fixture.bot.home ?? undefined,
      before
    )
  ).toEqual([])
  await chatAnswer(id)
})

it('drops read unanswered Slack mail at an ended CLI Home and leaves its mail there', async () => {
  const id = await openPointer()
  expect((await settled(fixture.read(id))).isError).not.toBe(true)
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(vi.waitFor(() => expect(fixture.posted).toHaveLength(2)))
  expect(fixture.posted.map((event) => event.outcome)).toEqual(['not_found', 'not_found'])
  expect(fixture.db.getMessageById(id)).toMatchObject({ read: 1, to_handle: TERMINAL_HANDLE })
  expect((await fixture.rows()).every((row) => row.fill?.outcome === 'not_found')).toBe(true)
})

it('hands only unread Slack keys to Chat while a read request still drops', async () => {
  await openPointer()
  const read = await fixture.deliver('slack-read')
  expect((await settled(fixture.read(read))).isError).not.toBe(true)
  fixture.stopRecovery()
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(vi.waitFor(() => expect(fixture.bot.home?.kind).toBe('chat')))
  expect((await fixture.rows()).map((row) => row.deliveryId)).toEqual(['slack-read'])
  await fixture.restartRecovery()
  await settled(vi.waitFor(() => expect(fixture.posted).toHaveLength(1)))
  expect(fixture.posted).toMatchObject([{ deliveryIds: ['slack-read'], outcome: 'not_found' }])
  expect(fixture.db.getMessageById(read)).toMatchObject({ read: 1, to_handle: TERMINAL_HANDLE })
  const moved = await settled(fixture.journal.read(fixture.chatId))
  expect(moved.map((row) => row.deliveryId).sort()).toEqual(['slack-carried', 'slack-head'])
  expect(moved.every((row) => !row.fill)).toBe(true)
})

it('drops unread Slack mail when the ended CLI session is no longer Home', async () => {
  const id = await openPointer()
  await settled(
    switchBotHome(fixture.context, fixture.bot.id, { kind: 'chat', sessionId: fixture.chatId })
  )
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(vi.waitFor(() => expect(fixture.posted).toHaveLength(2)))
  expect(fixture.posted.map((event) => event.outcome)).toEqual(['not_found', 'not_found'])
  expect(fixture.db.getMessageById(id)).toMatchObject({ read: 0, to_handle: TERMINAL_HANDLE })
  expect((await fixture.rows()).every((row) => row.fill?.outcome === 'not_found')).toBe(true)
})
