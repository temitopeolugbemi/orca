// @orca-isolated-worker -- Real hook ingress, PTY screens and MCP mailbox reads.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../agent-hooks/server/testing/server.test-fixtures'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../shared/agent-status/contracts/agent-status-freshness'
import { botCliMailboxFixture, settled } from './bot-cli-mailbox.test-fixture'
import { PANE_KEY, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { capturedClaudeScreen } from './bot-cli-claude-2.1.337.test-fixture'
import { claudeInputScreen } from './bot-cli-input-screen.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { homeAsk } from './bot-home-senders.test-fixture'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let fixture: Awaited<ReturnType<typeof botCliMailboxFixture>>
let server: AgentHookServer
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliMailboxFixture({ initialPrompt: false })
  await fixture.otherCli('term_requester')
  fixture.rows.length = 0
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(fixture.root, 'hook-server') })
  server.setClaudePermissionHolds(fixture.runtime.terminalWorkerApprovals)
})
afterEach(async () => {
  server?.stop()
  vi.restoreAllMocks()
  await fixture?.close()
})

async function hook(hookEventName: string, extra: Record<string, unknown> = {}) {
  const response = await settled(
    postHookEvent(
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
  )
  expect(response.status).toBe(204)
  fixture.rows.splice(0, fixture.rows.length, ...server.getStatusSnapshotForPane(PANE_KEY))
}

const ownerWrite = (data: string) =>
  settled(
    Promise.resolve(
      createPtyWriteInput({ runtime: fixture.runtime }).writePtyInput({
        id: PTY_ID,
        data,
        inputKind: 'driving'
      })
    )
  )
const pace = () => settled(new Promise((resolve) => setTimeout(resolve, 10_000)))
const pointerWrites = () =>
  fixture.write.mock.calls.filter(([, data]) => data.includes('Orca mail:'))
const enterWrites = () => fixture.write.mock.calls.filter(([, data]) => data === '\r')

async function idle() {
  expect(await ownerWrite('Previous task\r')).toBe(true)
  await hook('UserPromptSubmit', { prompt: 'Previous task' })
  await hook('Stop')
  expect(fixture.rows[0]?.state).toBe('done')
  await settled(fixture.screen(capturedClaudeScreen('idleWithRecap')))
  fixture.write.mockClear()
}

async function ageRow() {
  const observedAt = fixture.rows[0]!.evidenceObservedAt ?? fixture.rows[0]!.receivedAt
  vi.setSystemTime(observedAt + AGENT_STATUS_STALE_AFTER_MS + 60_000)
  await settled(fixture.screen(capturedClaudeScreen('idleWithRecap')))
  expect(Date.now() - observedAt).toBeGreaterThan(AGENT_STATUS_STALE_AFTER_MS)
}

async function sendMail() {
  await settled(homeAsk(fixture))
  await pace()
}

async function expectHeldMail() {
  await sendMail()
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById('msg_home_ask')).toMatchObject({ delivered_at: null, read: 0 })
}

async function expectDeliveredOnceAndRead() {
  await sendMail()
  expect(pointerWrites()).toEqual([
    [PTY_ID, '\nOrca mail: use mcp__orca__read_message with messageId for each: msg_home_ask.\n']
  ])
  expect(enterWrites()).toEqual([[PTY_ID, '\r']])
  expect(fixture.db.getMessageById('msg_home_ask')).toMatchObject({
    delivered_at: expect.any(String),
    read: 0
  })
  fixture.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await pace()
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
  await hook('UserPromptSubmit', { prompt: 'Read Orca mail' })
  expect((await settled(fixture.read('msg_home_ask'))).isError).not.toBe(true)
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
}

it('delivers and reads CLI Home mail once after 31 idle minutes with the captured recap', async () => {
  await idle()
  await ageRow()
  await expectDeliveredOnceAndRead()
})

it('holds stale idle CLI Home mail while a dialog covers the composer', async () => {
  await idle()
  await ageRow()
  await settled(fixture.screen(capturedClaudeScreen('mcp')))
  await expectHeldMail()
})

it('holds stale idle CLI Home mail while the owner has a composer draft', async () => {
  await idle()
  await ageRow()
  expect(await ownerWrite('Owner draft')).toBe(true)
  await settled(fixture.screen(claudeInputScreen('Owner draft', false)))
  fixture.write.mockClear()
  await expectHeldMail()
})

it('holds stale working CLI Home mail despite an idle-looking recap composer', async () => {
  await hook('UserPromptSubmit', { prompt: 'Still running' })
  expect(fixture.rows[0]?.state).toBe('working')
  await ageRow()
  await expectHeldMail()
})

it('holds stale waiting CLI Home mail while a hook approval remains open', async () => {
  await hook('UserPromptSubmit', { prompt: 'Await permission' })
  await hook('PermissionRequest', { tool_use_id: 'idle-mail-permission', tool_name: 'Bash' })
  expect(fixture.rows[0]?.state).toBe('waiting')
  await ageRow()
  expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(true)
  await expectHeldMail()
})

it('keeps fresh idle CLI Home mail delivery and reads unchanged', async () => {
  await idle()
  await expectDeliveredOnceAndRead()
})

it('holds stale idle CLI Home mail without a trusted composer screen', async () => {
  await idle()
  await ageRow()
  await settled(fixture.screen(''))
  await expectHeldMail()
})
