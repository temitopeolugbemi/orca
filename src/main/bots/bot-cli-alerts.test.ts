// @orca-isolated-worker -- This suite owns the session store and notification transport.
import type * as Timers from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliInputFixture, PTY_ID, PANE_KEY, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { claudeInputScreen, UNKNOWN_SCREEN } from './bot-cli-input-screen.test-fixture'
import { capturedClaudeScreen } from './bot-cli-claude-2.1.337.test-fixture'
import type {
  MobileNotificationDispatchEvent,
  MobileNotificationEvent
} from '../runtime/push/notifications/runtime-mobile-notification-controller'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../runtime/construction/runtime-desktop-surface'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { NOTIFICATION_METHODS } from '../runtime/rpc/methods/notifications/notifications'
import type { RpcResponse } from '../runtime/rpc/core'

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
let dismissed: string[]
const desktop = getRuntimeDesktopSurface()
beforeEach(async () => {
  fixture = await botCliInputFixture()
  events = []
  dismissed = []
  const nativeNotices = new Set<string>()
  setRuntimeDesktopSurface({
    ...desktop,
    showNotification: ({ notificationId }) => {
      if (notificationId) {
        nativeNotices.add(notificationId)
      }
      return true
    },
    dismissNotification: (id) => {
      if (nativeNotices.delete(id)) {
        dismissed.push(id)
      }
    }
  })
  fixture.runtime.onNotificationDispatched((event) => events.push(event))
})
afterEach(async () => {
  await fixture?.close()
  setRuntimeDesktopSurface(desktop)
})
const notices = (kind: string) =>
  events.filter(
    (event): event is MobileNotificationDispatchEvent =>
      event.type === 'notification' && event.notificationId?.includes(`:${kind}:`) === true
  )
function retired(id: string) {
  expect(
    events.filter((event) => event.type === 'dismiss' && event.notificationId === id)
  ).toHaveLength(1)
  expect(dismissed.filter((entry) => entry === id)).toHaveLength(1)
}

it('alerts once after ten minutes of held bot mail and clears only after delivery', async () => {
  await fixture.screen(UNKNOWN_SCREEN)
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(599_999)
  expect(notices('held-delivery')).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(notices('held-delivery')).toHaveLength(1)
  const notice = notices('held-delivery')[0]!
  expect(notice).toMatchObject({
    paneKey: PANE_KEY,
    body: expect.stringContaining(`terminal switch --terminal ${TERMINAL_HANDLE}`)
  })
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toBeNull()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(notices('held-delivery')).toHaveLength(1)
  fixture.status()
  await fixture.screen(claudeInputScreen())
  expect(dismissed).not.toContain(notice.notificationId)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fixture.db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  retired(notice.notificationId!)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
  await fixture.screen(UNKNOWN_SCREEN)
  fixture.message()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(notices('held-delivery')).toHaveLength(2)
})

it('alerts after a turn ends without a recognised composer and clears on recognition', async () => {
  await fixture.screen(capturedClaudeScreen('idle'))
  fixture.runtime.botCliAlerts.watch(PTY_ID)
  await fixture.screen('An unfamiliar screen')
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('Stop'))
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('UserPromptSubmit'))
  await vi.advanceTimersByTimeAsync(120_000)
  expect(notices('unrecognised-screen')).toHaveLength(0)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('Stop'))
  await vi.advanceTimersByTimeAsync(59_999)
  expect(notices('unrecognised-screen')).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(notices('unrecognised-screen')).toHaveLength(1)
  const notice = notices('unrecognised-screen')[0]!
  expect(notice.body).toContain('Claude 2.1.337')
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual(['unrecognised-screen'])
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('Stop'))
  await vi.advanceTimersByTimeAsync(120_000)
  expect(notices('unrecognised-screen')).toHaveLength(1)
  await fixture.screen(capturedClaudeScreen('idle'))
  await vi.advanceTimersByTimeAsync(1_000)
  retired(notice.notificationId!)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('UserPromptSubmit'))
  await fixture.screen(UNKNOWN_SCREEN)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('StopFailure'))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(notices('unrecognised-screen')).toHaveLength(2)
})

it('alerts once per hook question after five minutes and clears matching answers', async () => {
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest', 'first'))
  await vi.advanceTimersByTimeAsync(240_000)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest', 'first'))
  await vi.advanceTimersByTimeAsync(59_999)
  expect(notices('permission-question')).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(notices('permission-question')).toHaveLength(1)
  const first = notices('permission-question')[0]!
  fixture.markers.set(PTY_ID, { paneKey: PANE_KEY })
  setStructuredAgentSessionHost(null)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toContain('permission-question')
  expect(dismissed).not.toContain(first.notificationId)
  setStructuredAgentSessionHost(fixture.host)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(notices('permission-question')).toHaveLength(1)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUseFailure', 'first'))
  await vi.advanceTimersByTimeAsync(1_000)
  retired(first.notificationId!)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest', 'second'))
  await vi.advanceTimersByTimeAsync(300_000)
  expect(notices('permission-question')).toHaveLength(2)
  expect(notices('permission-question')[1]!.notificationId).not.toBe(first.notificationId)
})

it('keeps concurrent bot questions independent and avoids a duplicate screen alert', async () => {
  await fixture.screen(capturedClaudeScreen('permission'))
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest', 'first'))
  await vi.advanceTimersByTimeAsync(60_000)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest', 'second'))
  await vi.advanceTimersByTimeAsync(240_000)
  expect(notices('permission-question')).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(notices('permission-question')).toHaveLength(2)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUse', 'first'))
  await vi.advanceTimersByTimeAsync(1_000)
  retired(notices('permission-question')[0]!.notificationId!)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toContain('permission-question')
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUse', 'second'))
  await fixture.screen(capturedClaudeScreen('idle'))
  await vi.advanceTimersByTimeAsync(1_000)
  retired(notices('permission-question')[1]!.notificationId!)
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
})

it('keeps short bot holds and recognised screens quiet', async () => {
  fixture.runtime.botCliAlerts.watch(PTY_ID)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(events).toEqual([])
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
  fixture.message()
  await vi.advanceTimersByTimeAsync(240_000)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUse'))
  await vi.advanceTimersByTimeAsync(600_000)
  expect(events).toEqual([])
})

it('keeps bot alerts owner-only on live and replay notification routes', async () => {
  const dispatcher = new RpcDispatcher({ runtime: fixture.runtime, methods: NOTIFICATION_METHODS })
  const owner: RpcResponse[] = []
  const shares: RpcResponse[] = []
  const connection = new AbortController()
  const subscription = dispatcher.dispatchStreamingObjects(
    { id: 'owner', authToken: '', method: 'notifications.subscribe', params: {} },
    (response) => owner.push(response),
    {
      caller: { kind: 'paired-device', deviceId: 'owner' },
      callerScope: { kind: 'owner' },
      connectionId: 'owner-alerts',
      connectionSignal: connection.signal
    }
  )
  await vi.advanceTimersByTimeAsync(0)
  for (const workspaceTier of [undefined, true] as const) {
    const options = {
      caller: { kind: 'paired-device' as const, deviceId: 'teammate' },
      callerScope: {
        kind: 'bot-share' as const,
        botId: 'bot-fixture',
        accountId: 'teammate',
        workspaceTier
      }
    }
    const shared = dispatcher.dispatchStreamingObjects(
      { id: 'shared', authToken: '', method: 'notifications.subscribe', params: {} },
      (response) => shares.push(response),
      options
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(shares.at(-1)).toMatchObject({ ok: false })
    await shared
    expect(
      await dispatcher.dispatch(
        {
          id: 'replay',
          authToken: '',
          method: 'notifications.getMissedSince',
          params: { lastSeenSeq: 0 }
        },
        options
      )
    ).toMatchObject({ ok: false })
  }
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
  await vi.advanceTimersByTimeAsync(300_000)
  expect(
    owner.filter(
      (response) => response.ok && (response.result as { type: string }).type === 'notification'
    )
  ).toHaveLength(1)
  expect(shares).toHaveLength(2)
  expect(shares.every((response) => !response.ok)).toBe(true)
  const ready = owner.find(
    (response) => response.ok && (response.result as { type: string }).type === 'ready'
  )
  expect(ready?.ok).toBe(true)
  if (ready?.ok) {
    fixture.runtime.cleanupSubscription((ready.result as { subscriptionId: string }).subscriptionId)
  }
  connection.abort()
  await subscription
})

it('leaves ordinary owner and agent terminals outside bot alert tracking', async () => {
  setStructuredAgentSessionHost(null)
  await fixture.screen(UNKNOWN_SCREEN)
  for (const caller of [{ kind: 'desktop' }, { kind: 'local-cli' }] as const) {
    fixture.asCaller(caller, () => {
      fixture.runtime.botCliAlerts.watch(PTY_ID)
      fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
      fixture.runtime.observeBotCliPointer(PTY_ID, ['ordinary-message'], true)
    })
  }
  await vi.advanceTimersByTimeAsync(900_000)
  expect(events).toEqual([])
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
})

it('clears bot alerts and stops rechecks when the session ends', async () => {
  await fixture.screen(UNKNOWN_SCREEN)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
  fixture.message()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(events.filter((event) => event.type === 'notification')).toHaveLength(3)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('SessionEnd'))
  for (const event of events.filter((event) => event.type === 'notification')) {
    retired(event.notificationId!)
  }
  expect(fixture.runtime.botCliAlerts.status(PTY_ID)).toEqual([])
  await vi.advanceTimersByTimeAsync(900_000)
  expect(events.filter((event) => event.type === 'notification')).toHaveLength(3)
})
