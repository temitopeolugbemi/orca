// @orca-isolated-worker -- This suite owns the session store and recording PTY provider.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliInputFixture, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import {
  writePtyFromRuntimeController,
  resizePtyFromRuntimeController
} from '../ipc/pty/runtime/operations'
import {
  killPtyFromRuntimeController,
  stopAndWaitPtyFromRuntimeController
} from '../ipc/pty/runtime/kill'
import type { BotShareCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcResponse } from '../runtime/rpc/core'
import {
  TerminalStreamOpcode,
  type TerminalStreamFrame
} from '../../shared/terminal/stream/terminal-stream-protocol'

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
beforeEach(async () => {
  fixture = await botCliInputFixture()
})
afterEach(async () => {
  await fixture?.close()
})
const CALLERS: RpcCallerIdentity[] = [
  { kind: 'desktop' },
  { kind: 'paired-device', deviceId: 'teammate-device' }
]
const SCOPES: BotShareCallerScope[] = [
  { kind: 'bot-share', botId: 'bot-fixture', accountId: 'teammate' },
  { kind: 'bot-share', botId: 'bot-fixture', accountId: 'teammate', workspaceTier: true }
]

it('refuses teammate sends at both tiers before the provider write', async () => {
  for (const scope of SCOPES) {
    for (const caller of CALLERS) {
      const response = await fixture.dispatcher.dispatch(
        {
          id: 'send',
          authToken: '',
          method: 'terminal.send',
          params: { terminal: TERMINAL_HANDLE, text: 'fixture', enter: true }
        },
        { caller, callerScope: scope }
      )
      expect(response).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      expect(() =>
        fixture.asCaller(
          caller,
          () => writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving'),
          scope
        )
      ).toThrow('watch-only')
      expect(() =>
        fixture.asCaller(
          caller,
          () =>
            writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving', {
              waitForSettlement: true
            }),
          scope
        )
      ).toThrow('watch-only')
    }
  }
  expect(fixture.write.mock.calls).toEqual([])
})

it('refuses teammate binary input at both tiers after subscription returns', async () => {
  for (const scope of SCOPES) {
    const handlers = new Map<number, (frame: TerminalStreamFrame) => void>()
    const abort = new AbortController()
    const events: RpcResponse[] = []
    const stream = fixture.dispatcher.dispatchStreamingObjects(
      {
        id: 'watch',
        authToken: '',
        method: 'terminal.subscribe',
        params: {
          terminal: TERMINAL_HANDLE,
          client: { type: 'desktop', id: 'teammate' },
          viewport: { cols: 90, rows: 25 },
          capabilities: { terminalBinaryStream: 1 }
        }
      },
      (event) => events.push(event),
      {
        caller: CALLERS[1],
        callerScope: scope,
        connectionId: 'teammate-connection',
        signal: abort.signal,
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
      expect(events.some((event) => event.ok === false)).toBe(false)
      expect(handlers.size).toBe(1)
      const [streamId, handler] = [...handlers.entries()][0]!
      handler({
        opcode: TerminalStreamOpcode.Input,
        streamId,
        seq: 0,
        payload: new TextEncoder().encode('fixture\r')
      })
      await vi.advanceTimersByTimeAsync(100)
      expect(fixture.write.mock.calls).toEqual([])
      expect(fixture.resize.mock.calls).toEqual([])
    } finally {
      abort.abort()
      await stream
    }
  }
})

it('refuses teammate resize at both tiers before the provider resize', () => {
  for (const scope of SCOPES) {
    for (const caller of CALLERS) {
      expect(() =>
        fixture.asCaller(
          caller,
          () => resizePtyFromRuntimeController(fixture.deps, PTY_ID, 90, 25),
          scope
        )
      ).toThrow('watch-only')
    }
  }
  expect(fixture.resize.mock.calls).toEqual([])
})

it('refuses teammate kill and stop at both tiers before stopping the process', async () => {
  for (const scope of SCOPES) {
    for (const caller of CALLERS) {
      expect(() =>
        fixture.asCaller(caller, () => killPtyFromRuntimeController(fixture.deps, PTY_ID), scope)
      ).toThrow('watch-only')
      await expect(
        fixture.asCaller(
          caller,
          () => stopAndWaitPtyFromRuntimeController(fixture.deps, PTY_ID),
          scope
        )
      ).rejects.toThrow('watch-only')
    }
  }
  expect(fixture.kill.mock.calls).toEqual([])
  expect(fixture.runtime.isPtyStopRequested(PTY_ID)).toBe(false)
})

it('refuses teammate pane and tab close while retaining the bot terminal', async () => {
  for (const scope of SCOPES) {
    for (const close of ['closeTerminal', 'closeTerminalTab'] as const) {
      await expect(
        fixture.asCaller(CALLERS[1]!, () => fixture.runtime[close](TERMINAL_HANDLE), scope)
      ).rejects.toThrow('watch-only')
    }
  }
  expect(fixture.runtime.resolveLeafForHandle(TERMINAL_HANDLE)?.ptyId).toBe(PTY_ID)
  expect(fixture.kill.mock.calls).toEqual([])
})

it('keeps teammate read and subscribe available at both tiers without fitting the PTY', async () => {
  for (const scope of SCOPES) {
    const options = { caller: CALLERS[1], callerScope: scope }
    const read = await fixture.dispatcher.dispatch(
      { id: 'read', authToken: '', method: 'terminal.read', params: { terminal: TERMINAL_HANDLE } },
      options
    )
    expect(read).toMatchObject({ ok: true })
    const events: RpcResponse[] = []
    const abort = new AbortController()
    const stream = fixture.dispatcher.dispatchStreamingObjects(
      {
        id: 'watch',
        authToken: '',
        method: 'terminal.subscribe',
        params: {
          terminal: TERMINAL_HANDLE,
          client: { type: 'desktop', id: 'teammate' },
          viewport: { cols: 90, rows: 25 }
        }
      },
      (event) => events.push(event),
      { ...options, signal: abort.signal }
    )
    try {
      await vi.advanceTimersByTimeAsync(100)
      expect(events).toContainEqual(
        expect.objectContaining({
          ok: true,
          streaming: true,
          result: expect.objectContaining({ type: 'scrollback' })
        })
      )
      expect(events.some((event) => event.ok === false)).toBe(false)
      expect(fixture.resize.mock.calls).toEqual([])
    } finally {
      abort.abort()
      await stream
    }
  }
})
