// @orca-isolated-worker -- This suite owns the session store and recording PTY provider.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliInputFixture, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import {
  registerSecondPane,
  SECOND_TERMINAL_HANDLE,
  TAB_ID,
  WORKTREE_ID
} from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import {
  TerminalStreamOpcode,
  encodeTerminalStreamJson,
  type TerminalStreamFrame
} from '../../shared/terminal/stream/terminal-stream-protocol'

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
beforeEach(async () => {
  fixture = await botCliInputFixture()
})
afterEach(async () => {
  await fixture?.close()
})

it('restricts chats-only multiplex subscriptions to the shared bot and keeps them watch-only', async () => {
  await registerSecondPane(fixture.runtime)
  const handlers = new Map<number, (frame: TerminalStreamFrame) => void>()
  const stream = fixture.dispatcher.dispatchStreamingObjects(
    { id: 'multiplex', authToken: '', method: 'terminal.multiplex', params: {} },
    () => {},
    {
      caller: { kind: 'paired-device', deviceId: 'teammate' },
      callerScope: { kind: 'bot-share', botId: 'bot-fixture', accountId: 'teammate' },
      connectionId: 'multiplex-fixture',
      sendBinary: () => {},
      registerBinaryStreamHandler: (id, handler) => {
        handlers.set(id, handler)
        return () => {
          handlers.delete(id)
        }
      }
    }
  )
  try {
    await vi.advanceTimersByTimeAsync(100)
    expect(handlers.has(0)).toBe(true)
    const subscribe = (streamId: number, terminal: string) =>
      handlers.get(0)!({
        opcode: TerminalStreamOpcode.Subscribe,
        streamId: 0,
        seq: 0,
        payload: encodeTerminalStreamJson({
          streamId,
          terminal,
          client: { type: 'desktop', id: 'teammate' },
          viewport: { cols: 90, rows: 25 }
        })
      })
    subscribe(1, SECOND_TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(100)
    expect(handlers.has(1)).toBe(false)
    subscribe(2, TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(100)
    expect(handlers.has(2)).toBe(true)
    handlers.get(2)!({
      opcode: TerminalStreamOpcode.Input,
      streamId: 2,
      seq: 0,
      payload: new TextEncoder().encode('fixture\r')
    })
    handlers.get(2)!({
      opcode: TerminalStreamOpcode.Resize,
      streamId: 2,
      seq: 0,
      payload: encodeTerminalStreamJson({ cols: 90, rows: 25 })
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(fixture.write.mock.calls).toEqual([])
    expect(fixture.resize.mock.calls).toEqual([])
  } finally {
    fixture.runtime.cleanupSubscriptionIfOwnedByConnection(
      'terminal-multiplex:multiplex-fixture',
      'multiplex-fixture'
    )
    await stream
  }
})

it('refuses a teammate layout close before removing a bot tab', async () => {
  for (const workspaceTier of [undefined, true] as const) {
    await expect(
      fixture.asCaller(
        { kind: 'paired-device', deviceId: 'teammate' },
        () =>
          fixture.runtime.applyLayoutCommand({
            type: 'closeTabs',
            workspace: WORKTREE_ID,
            tabIds: [TAB_ID]
          }),
        {
          kind: 'bot-share',
          botId: 'bot-fixture',
          accountId: 'teammate',
          workspaceTier
        }
      )
    ).rejects.toThrow('watch-only')
  }
  expect(fixture.runtime.resolveLeafForHandle(TERMINAL_HANDLE)?.ptyId).toBe('pty-mailbox')
  expect(fixture.kill.mock.calls).toEqual([])
})
