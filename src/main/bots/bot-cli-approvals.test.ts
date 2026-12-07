// @orca-isolated-worker -- This suite owns the session store and recording PTY provider.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { botCliInputFixture, PANE_KEY, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { PERMISSION_SCREEN } from './bot-cli-input-screen.test-fixture'
import { TerminalWorkerApprovalHolds } from '../runtime/orchestration/workers/approvals/terminal-worker-approval-holds'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
beforeEach(async () => {
  fixture = await botCliInputFixture()
})
afterEach(async () => {
  await fixture?.close()
})

it('refuses teammate hook answers at both tiers before the approval channel', async () => {
  const db = fixture.db
  const run = db.createRun({
    objective: 'Fixture approval',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'Read fixture notes' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: TERMINAL_HANDLE,
    assigneePaneKey: PANE_KEY,
    creator: { kind: 'system' },
    maxDepth: 1
  })
  const answers: unknown[] = []
  const holds = new TerminalWorkerApprovalHolds({
    getDb: () => db,
    isWaitingForMail: () => false,
    notify: () => {},
    resolveWorker: () => ({ db, handle: TERMINAL_HANDLE, dispatch }),
    canAnswerPane: () => true,
    processIncarnation: () => 'mailbox-incarnation',
    readScreen: () => PERMISSION_SCREEN,
    readToolRecord: async () => null,
    now: () => Date.now(),
    setTimer: () => ({ cancel() {} })
  })
  expect(
    holds.admit({
      event: {
        ...fixture.event('PermissionRequest'),
        providerSession: {
          key: 'session_id',
          id: 'fixture-provider-session',
          transcriptPath: '/fixture/transcript.jsonl'
        }
      },
      promptId: 'fixture-prompt',
      openChannel: () => ({
        answer: async (answer) => {
          answers.push(answer)
          return true
        },
        onEnd: () => {}
      })
    })
  ).toBe(true)
  const approval = await holds.takeOpenApproval(PANE_KEY, dispatch.id)
  expect(approval?.approvalId).toEqual(expect.any(String))
  fixture.markers.set(PTY_ID, { paneKey: PANE_KEY })
  for (const host of [fixture.host, null]) {
    setStructuredAgentSessionHost(host)
    for (const workspaceTier of [undefined, true] as const) {
      const answer = fixture.asCaller(
        { kind: 'paired-device', deviceId: 'teammate' },
        () =>
          holds.answer({
            dispatchId: dispatch.id,
            approvalId: approval!.approvalId,
            decision: 'allow',
            message: ''
          }),
        {
          kind: 'bot-share',
          botId: 'bot-fixture',
          accountId: 'teammate',
          workspaceTier
        }
      )
      await expect(
        Promise.race([answer, Promise.resolve('approval guard did not refuse before awaiting')])
      ).rejects.toThrow('watch-only')
    }
  }
  expect(answers).toEqual([])
  expect(holds.hasOpenApproval(PANE_KEY)).toBe(true)
})

it('keeps concurrent hook approvals open until each matching tool finishes', () => {
  const observe = fixture.runtime.terminalWorkerApprovals
  observe.observe(fixture.event('PermissionRequest', 'first'))
  observe.observe(fixture.event('PermissionRequest', 'second'))
  observe.observe(fixture.event('PostToolUse', 'first'))
  expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(true)
  observe.observe({ ...fixture.event('PostToolUse', 'second'), isReplay: true })
  expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(true)
  observe.observe(fixture.event('PostToolUseFailure', 'second'))
  expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(false)
})
