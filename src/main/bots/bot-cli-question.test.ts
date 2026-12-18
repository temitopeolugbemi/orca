// @orca-isolated-worker -- Real hook ingress, MCP tools and question reconciliation.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../agent-hooks/server/testing/server.test-fixtures'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import { getQuestionTaker } from '../runtime/orchestration/db/messages/mail-taker'
import { notifyAgentQuestionLazy } from '../runtime/orchestration/restored-worker-mail-startup'
import { botCliMailboxFixture, settled } from './bot-cli-mailbox.test-fixture'
import { PANE_KEY, PTY_ID } from './bot-cli-input.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { homeAsk } from './bot-home-senders.test-fixture'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let fixture: Awaited<ReturnType<typeof botCliMailboxFixture>>
let server: AgentHookServer
let detach: (() => void) | undefined
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliMailboxFixture({ initialPrompt: false })
  const asker = await fixture.otherCli('term_requester')
  const livePane = fixture.runtime.getLiveTerminalPaneKey.bind(fixture.runtime)
  vi.spyOn(fixture.runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
    handle === 'term_requester' ? asker.cli!.paneKey : livePane(handle)
  )
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(fixture.root, 'hook-server') })
  server.setClaudePermissionHolds(fixture.runtime.terminalWorkerApprovals)
  detach = fixture.runtime.agentTransitions.attach(server)
  fixture.runtime['startQuestionReconciler'](fixture.db, (taker, ids, chat) =>
    notifyAgentQuestionLazy(fixture.runtime, taker, ids, chat)
  )
})
afterEach(async () => {
  fixture?.runtime['stopQuestionReconciler']?.()
  detach?.()
  server?.stop()
  vi.restoreAllMocks()
  await fixture?.close()
})

async function hook(hookEventName: string, extra: Record<string, unknown> = {}) {
  const response = await postHookEvent(
    server,
    buildBody(
      {
        hook_event_name: hookEventName,
        session_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        cwd: fixture.root,
        permission_mode: 'default',
        ...extra
      },
      { paneKey: PANE_KEY, tabId: PANE_KEY.split(':')[0], worktreeId: 'folder:w1' }
    )
  )
  expect(response.status).toBe(204)
}

const reconcile = () => settled(fixture.runtime.questionReconciler!.settled())
const mail = () => fixture.db.getAllMessagesForHandle('term_requester')
const outcome = () => fixture.db.getBotRequestOutcome('msg_home_ask')

async function takeQuestion() {
  await homeAsk(fixture)
  expect(
    await createPtyWriteInput({ runtime: fixture.runtime }).writePtyInput({
      id: PTY_ID,
      data: 'Read Orca mail\r',
      inputKind: 'driving'
    })
  ).toBe(true)
  await hook('UserPromptSubmit', { prompt: 'Read Orca mail' })
  expect((await settled(fixture.read('msg_home_ask'))).isError).not.toBe(true)
  expect(getQuestionTaker(fixture.db, 'msg_home_ask')).toBe(`session:${fixture.sessionId}`)
  await reconcile()
}

it('keeps a CLI Home question open through a hook permission wait until its MCP reply', async () => {
  await takeQuestion()
  await hook('PermissionRequest', {
    tool_use_id: 'reply-question',
    tool_name: 'mcp__orca__reply_message',
    tool_input: { messageId: 'msg_home_ask', body: '5' }
  })
  expect(server.getStatusSnapshotForPane(PANE_KEY)[0]?.state).toBe('waiting')
  await vi.advanceTimersByTimeAsync(90_000)
  await reconcile()
  expect(mail()).toEqual([])
  expect(outcome()).toBeNull()
  expect(
    await createPtyWriteInput({ runtime: fixture.runtime }).writePtyInput({
      id: PTY_ID,
      data: '1\r',
      inputKind: 'driving'
    })
  ).toBe(true)
  expect((await settled(fixture.reply('msg_home_ask', '5'))).isError).not.toBe(true)
  await hook('PostToolUse', {
    tool_use_id: 'reply-question',
    tool_name: 'mcp__orca__reply_message'
  })
  await hook('Stop')
  await reconcile()
  expect(mail()).toMatchObject([{ body: '5', reply_to: 'msg_home_ask' }])
  expect(mail()).toHaveLength(1)
  expect(outcome()).toBe('answered')
})

it('tells the asker when a CLI Home stops without replying to its read question', async () => {
  await takeQuestion()
  expect(mail()).toEqual([])
  await hook('Stop')
  expect(server.getStatusSnapshotForPane(PANE_KEY)[0]?.state).toBe('done')
  await reconcile()
  expect(mail()).toHaveLength(1)
  expect(mail()[0]?.body).toContain('ended its turn without answering your question')
  expect(outcome()).toBe('unanswered')
})

it('tells the asker when a CLI Home session ends while its reply awaits permission', async () => {
  await takeQuestion()
  await hook('PermissionRequest', {
    tool_use_id: 'reply-question',
    tool_name: 'mcp__orca__reply_message'
  })
  expect(mail()).toEqual([])
  await settled(fixture.home('chat'))
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await reconcile()
  expect(mail()).toHaveLength(1)
  expect(mail()[0]?.body).toContain('ended its turn without answering your question')
  expect(outcome()).toBe('unanswered')
})

it('keeps a CLI Home question open at an idle session boundary without a turn Stop', async () => {
  await takeQuestion()
  await hook('SessionStart', { source: 'clear' })
  expect(server.getStatusSnapshotForPane(PANE_KEY)[0]?.state).toBe('done')
  await reconcile()
  expect(mail()).toEqual([])
  expect(outcome()).toBeNull()
  await hook('UserPromptSubmit', { prompt: 'Continue with the question' })
  await hook('Stop')
  await reconcile()
  expect(mail()).toHaveLength(1)
  expect(outcome()).toBe('unanswered')
})
