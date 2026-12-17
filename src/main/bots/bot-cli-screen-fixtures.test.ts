// @orca-isolated-worker -- This suite owns the session store and captured terminal screens.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliInputFixture, PTY_ID } from './bot-cli-input.test-fixture'
import { capturedClaudeScreen } from './bot-cli-claude-2.1.337.test-fixture'
import type { MobileNotificationEvent } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
let events: MobileNotificationEvent[]
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliInputFixture()
  events = []
  fixture.runtime.onNotificationDispatched((event) => events.push(event))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fixture?.close()
})

it('recognises the captured Claude 2.1.337 idle composer', async () => {
  await fixture.screen(capturedClaudeScreen('idle'))
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBeNull()
  fixture.runtime.botCliAlerts.watch(PTY_ID)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(events).toEqual([])
  const input = createPtyWriteInput({ runtime: fixture.runtime })
  expect(
    await input.writePtyInput({
      id: PTY_ID,
      data: 'Try "fix typecheck errors"',
      inputKind: 'driving'
    })
  ).toBe(true)
  await fixture.screen(capturedClaudeScreen('idle').replace('\x1b[2m', '').replace('\x1b[22m', ''))
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
})

async function dialogAlerts(kind: 'mcp' | 'permission') {
  await fixture.screen(capturedClaudeScreen(kind))
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  fixture.runtime.botCliAlerts.watch(PTY_ID)
  const questions = () =>
    events.filter(
      (event) =>
        event.type === 'notification' && event.notificationId?.includes(':permission-question:')
    )
  await vi.advanceTimersByTimeAsync(299_999)
  expect(questions()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(questions()).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(questions()).toHaveLength(1)
  await fixture.screen(capturedClaudeScreen('idle'))
  await vi.advanceTimersByTimeAsync(1_000)
  const question = questions()[0]!
  expect(
    events.some(
      (event) => event.type === 'dismiss' && event.notificationId === question.notificationId
    )
  ).toBe(true)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
  await fixture.screen(capturedClaudeScreen(kind))
  await vi.advanceTimersByTimeAsync(301_000)
  expect(questions()).toHaveLength(2)
}

it('recognises the captured Claude 2.1.337 MCP dialog and retires its alert', async () => {
  await dialogAlerts('mcp')
})

it('recognises the captured Claude 2.1.337 permission prompt and retires its alert', async () => {
  await dialogAlerts('permission')
})
