// @orca-isolated-worker -- This suite owns the session store and recording PTY provider.
import type * as Timers from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliInputFixture, PANE_KEY, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  claudeInputScreen,
  MCP_SCREEN,
  PERMISSION_SCREEN,
  TRUST_SCREEN,
  UNKNOWN_SCREEN
} from './bot-cli-input-screen.test-fixture'
import { isMailboxPointer } from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import { USER_INPUT_HOLD_CAP_MS } from '../runtime/terminal/wait/claude-open-dialog-hold'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import type { MobileNotificationEvent } from '../runtime/push/notifications/runtime-mobile-notification-controller'

vi.mock('node:timers/promises', async (load) => {
  const timers = await load<{ default: typeof Timers }>()
  return {
    ...timers.default,
    // Bun's named exports retain the real timer after fakeNodeBuiltins patches the default export.
    setTimeout: (...args: Parameters<typeof timers.default.setTimeout>) =>
      timers.default.setTimeout(...args)
  }
})

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliInputFixture()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fixture?.close()
})
const pointerWrites = () => fixture.write.mock.calls.filter(([, data]) => isMailboxPointer(data))
const enterWrites = () => fixture.write.mock.calls.filter(([, data]) => data === '\r')

it('holds bot mail beyond the draft cap until the owner empties the composer', async () => {
  const events: MobileNotificationEvent[] = []
  fixture.runtime.onNotificationDispatched((event) => events.push(event))
  const input = createPtyWriteInput({ runtime: fixture.runtime })
  expect(await input.writePtyInput({ id: PTY_ID, data: 'Owner draft', inputKind: 'driving' })).toBe(
    true
  )
  await fixture.screen(claudeInputScreen('Owner draft', false))
  fixture.write.mockClear()
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(USER_INPUT_HOLD_CAP_MS + 10_000)
  fixture.status()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById(message.id)).toMatchObject({ delivered_at: null, read: 0 })
  expect(
    events.filter(
      (event) => event.type === 'notification' && event.notificationId?.includes(':held-delivery:')
    )
  ).toHaveLength(1)
  expect(
    events.filter(
      (event) =>
        event.type === 'notification' && event.notificationId?.includes(':unrecognised-screen:')
    )
  ).toEqual([])
  expect(await input.writePtyInput({ id: PTY_ID, data: '\u0015', inputKind: 'driving' })).toBe(true)
  await fixture.screen(claudeInputScreen('', false))
  fixture.status()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
})

it('does not submit a staged bot pointer after the owner adds a draft', async () => {
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(100)
  expect(pointerWrites()).toHaveLength(1)
  const pointer = String(pointerWrites()[0]![1]).trim()
  const input = createPtyWriteInput({ runtime: fixture.runtime })
  expect(
    await input.writePtyInput({ id: PTY_ID, data: ' Owner draft', inputKind: 'driving' })
  ).toBe(true)
  await fixture.screen(claudeInputScreen(`${pointer} Owner draft`, false))
  fixture.write.mockClear()
  await vi.advanceTimersByTimeAsync(USER_INPUT_HOLD_CAP_MS + 10_000)
  fixture.status()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toBeNull()
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toContain('held-delivery')
})

it('names only the read tool and message id in a bot CLI Home notice', async () => {
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toEqual([
    [PTY_ID, `\nOrca mail: use mcp__orca__read_message with messageId for each: ${message.id}.\n`]
  ])
  expect(enterWrites()).toEqual([[PTY_ID, '\r']])
  expect(fixture.db.getMessageById(message.id)?.read).toBe(0)
})

async function resumesOnce() {
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(12_000)
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById(message.id)).toMatchObject({ delivered_at: null, read: 0 })
  fixture.status()
  await fixture.screen(claudeInputScreen('', false))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([[PTY_ID, '\r']])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  fixture.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
}

it('holds a marked bot pointer until its record loads and then delivers exactly once', async () => {
  fixture.markers.set(PTY_ID, { paneKey: PANE_KEY })
  setStructuredAgentSessionHost(null)
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(12_000)
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById(message.id)).toMatchObject({ delivered_at: null, read: 0 })
  setStructuredAgentSessionHost(fixture.host)
  fixture.status()
  await fixture.screen(claudeInputScreen('', false))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([[PTY_ID, '\r']])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  fixture.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
})

it('holds a pointer at a permission prompt and delivers once after dismissal', async () => {
  await fixture.screen(PERMISSION_SCREEN)
  await resumesOnce()
})
it('holds a pointer at the MCP selection dialog and delivers once after dismissal', async () => {
  await fixture.screen(MCP_SCREEN)
  await resumesOnce()
})
it('holds a pointer at the folder trust dialog and delivers once after dismissal', async () => {
  await fixture.screen(TRUST_SCREEN)
  await resumesOnce()
})
it('holds a pointer at an unknown dialog and delivers once after dismissal', async () => {
  await fixture.screen(UNKNOWN_SCREEN)
  await resumesOnce()
})
it('holds a pointer while Claude works and delivers once after idle', async () => {
  fixture.status('working')
  await resumesOnce()
})
it('holds a pointer without a status row and delivers once after idle', async () => {
  fixture.rows.length = 0
  await resumesOnce()
})
it('holds a pointer at a stale idle row and delivers once after fresh idle', async () => {
  fixture.status('done', 31 * 60_000)
  await resumesOnce()
})
it('holds a pointer with an unreadable screen and delivers once after idle', async () => {
  await fixture.screen('')
  await resumesOnce()
})

it('checks positive idle again at the pointer text write', async () => {
  fixture.status('working')
  await vi.advanceTimersByTimeAsync(4_000)
  const pointerPty = fixture.runtime['orchestrationPointerPty']()
  expect(pointerPty.isAgentSettledForDelivery(PTY_ID)).toBe(false)
  expect(pointerPty.isPtyBlockedBeforeEnter!(PTY_ID)).toBe(true)
  expect(pointerPty.canResumeDeferredEnter!(PTY_ID)).toBe(false)
  const outcome = await pointerPty.writePty(PTY_ID, 'fixture pointer')
  expect(outcome).toEqual({ outcome: 'refused', reason: 'provider_refused_write' })
  expect(fixture.write.mock.calls).toEqual([])
})

it('defers a staged pointer Enter through dialogs and resumes without duplicate text', async () => {
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(100)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(0)
  const pointer = String(pointerWrites()[0]![1]).trim()
  fixture.paint(MCP_SCREEN.join('\r\n'))
  await vi.advanceTimersByTimeAsync(12_000)
  expect(enterWrites()).toHaveLength(0)
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toBeNull()
  await fixture.screen(UNKNOWN_SCREEN)
  await vi.advanceTimersByTimeAsync(6_000)
  expect(enterWrites()).toHaveLength(0)
  await fixture.screen(claudeInputScreen(pointer, false))
  fixture.status('working')
  await vi.advanceTimersByTimeAsync(6_000)
  expect(enterWrites()).toHaveLength(0)
  fixture.status()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([[PTY_ID, '\r']])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  fixture.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
})

it('holds a pointer retry Enter until the same notice returns to an idle composer', async () => {
  let enters = 0
  fixture.setAfterEnter(() => {
    fixture.paint(++enters === 1 ? UNKNOWN_SCREEN.join('\r\n') : claudeInputScreen('', false))
  })
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(12_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toBeNull()
  const pointer = String(pointerWrites()[0]![1]).trim()
  fixture.status()
  await fixture.screen(claudeInputScreen(pointer, false))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([
    [PTY_ID, '\r'],
    [PTY_ID, '\r']
  ])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  fixture.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(enterWrites()).toHaveLength(2)
})

it('holds the pointer for an open hook approval even at the idle composer', async () => {
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(12_000)
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toBeNull()
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUse'))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([[PTY_ID, '\r']])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
})

it('retains a pointer through a permission hook before retry Enter', async () => {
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
  await vi.advanceTimersByTimeAsync(12_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([[PTY_ID, '\r']])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toBeNull()
  const pointer = String(pointerWrites()[0]![1]).trim()
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUseFailure'))
  fixture.status()
  await fixture.screen(claudeInputScreen(pointer, false))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([
    [PTY_ID, '\r'],
    [PTY_ID, '\r']
  ])
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  fixture.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(2)
})

it('keeps mailbox pointer writes internal when an agent triggers delivery', async () => {
  fixture.asCaller({ kind: 'local-cli' }, () => fixture.message())
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([[PTY_ID, '\r']])
  expect(fixture.runtime.terminalRunFacts.readInputStamp(PTY_ID)).toBeUndefined()
})
