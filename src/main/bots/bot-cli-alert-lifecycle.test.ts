// @orca-isolated-worker -- This suite owns the session store and recording PTY provider.
import type * as Timers from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliInputFixture, PTY_ID, PANE_KEY, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import {
  claudeInputScreen,
  UNKNOWN_SCREEN,
  PERMISSION_SCREEN
} from './bot-cli-input-screen.test-fixture'
import { capturedClaudeScreen } from './bot-cli-claude-2.1.337.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { MobileNotificationEvent } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import { isMailboxPointer } from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'

vi.mock('node:timers/promises', async (load) => {
  const timers = await load<{ default: typeof Timers }>()
  return {
    ...timers.default,
    setTimeout: (...args: Parameters<typeof timers.default.setTimeout>) =>
      timers.default.setTimeout(...args)
  }
})

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
let events: MobileNotificationEvent[]
beforeEach(async () => {
  fixture = await botCliInputFixture()
  events = []
  fixture.runtime.onNotificationDispatched((event) => events.push(event))
})
afterEach(async () => {
  await fixture?.close()
})
const notices = (kind: string) =>
  events.filter(
    (event) => event.type === 'notification' && event.notificationId?.includes(`:${kind}:`)
  )

it('alerts for marked bot mail before its record loads and clears after recovery', async () => {
  fixture.markers.set(PTY_ID, { paneKey: PANE_KEY })
  setStructuredAgentSessionHost(null)
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(599_999)
  expect(notices('held-delivery')).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(notices('held-delivery')).toHaveLength(1)
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toBeNull()
  setStructuredAgentSessionHost(fixture.host)
  fixture.status()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
  expect(events.filter((event) => event.type === 'dismiss')).toHaveLength(1)
})

it('alerts while retry Enter holds bot mail and clears after the same notice submits', async () => {
  let enters = 0
  fixture.setAfterEnter(() => {
    if (++enters === 1) {
      fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
      fixture.status('waiting')
      fixture.paint(PERMISSION_SCREEN.join('\r\n'))
    } else {
      fixture.paint(claudeInputScreen('', false))
    }
  })
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(602_000)
  expect(notices('held-delivery')).toHaveLength(1)
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toBeNull()
  expect(enters).toBe(1)
  const pointer = fixture.write.mock.calls.find(([, data]) => isMailboxPointer(data))![1].trim()
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUse'))
  fixture.status()
  await fixture.screen(claudeInputScreen(pointer, false))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(enters).toBe(2)
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
  const held = notices('held-delivery')[0]!
  expect(
    events.some((event) => event.type === 'dismiss' && event.notificationId === held.notificationId)
  ).toBe(true)
})

it('seeds bot screen checks from restored agent rows without inventing held mail', async () => {
  await fixture.screen(UNKNOWN_SCREEN)
  const detach = fixture.runtime.agentTransitions.attach({
    getStatusSnapshot: () => fixture.rows,
    getStatusSnapshotForPane: () => fixture.rows,
    subscribeStatusRowMutations: () => () => {}
  })
  try {
    await vi.advanceTimersByTimeAsync(59_999)
    expect(notices('unrecognised-screen')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(notices('unrecognised-screen')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(notices('held-delivery')).toHaveLength(0)
    expect(notices('unrecognised-screen')).toHaveLength(1)
  } finally {
    detach()
  }
})

it('keeps a screen question alert through an unreadable frame until the composer returns', async () => {
  await fixture.screen(capturedClaudeScreen('mcp'))
  fixture.runtime.botCliAlerts.watch(PTY_ID)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(notices('permission-question')).toHaveLength(1)
  await fixture.screen('')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toContain('permission-question')
  expect(events.filter((event) => event.type === 'dismiss')).toEqual([])
  await fixture.screen(capturedClaudeScreen('idle'))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
  expect(events.filter((event) => event.type === 'dismiss')).toHaveLength(2)
})

it('starts a fresh hold when delivered mail is replaced before the next screen check', async () => {
  await fixture.screen(UNKNOWN_SCREEN)
  const first = fixture.message()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(notices('held-delivery')).toHaveLength(1)
  fixture.db.markAsDelivered([first.id], TERMINAL_HANDLE)
  fixture.message()
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).not.toContain('held-delivery')
  await vi.advanceTimersByTimeAsync(599_999)
  expect(notices('held-delivery')).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(notices('held-delivery')).toHaveLength(2)
})
