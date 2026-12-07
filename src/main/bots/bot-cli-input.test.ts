// @orca-isolated-worker -- This suite owns the session store and recording PTY provider.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { botCliInputFixture, PTY_ID, PANE_KEY, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import {
  claudeInputScreen,
  MCP_SCREEN,
  PERMISSION_SCREEN,
  TRUST_SCREEN,
  UNKNOWN_SCREEN
} from './bot-cli-input-screen.test-fixture'
import { writePtyFromRuntimeController } from '../ipc/pty/runtime/operations'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import { runWithActiveRpcContext } from '../runtime/rpc/callers/active-call'
import { sendTerminalStreamInput } from '../runtime/rpc/methods/terminal/terminal-input-delivery'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type { TerminalStreamFrame } from '../../shared/terminal/stream/terminal-stream-protocol'
import { TerminalStreamOpcode } from '../../shared/terminal/stream/terminal-stream-protocol'
import {
  markHiddenRendererPty,
  clearHiddenRendererPtyDeliveryState
} from '../ipc/pty/delivery/pty-hidden-delivery-gate'

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
beforeEach(async () => {
  fixture = await botCliInputFixture()
})
afterEach(async () => {
  await fixture?.close()
})
const LOCAL: RpcCallerIdentity = { kind: 'local-cli' }
const REMOTE: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'agent-device', agent: true }

async function refuses(
  screen: readonly string[] | string,
  state: 'waiting' | 'working' | 'done' = 'done'
) {
  fixture.status(state)
  await fixture.screen(screen)
  for (const caller of [LOCAL, REMOTE]) {
    for (const kind of ['driving', 'orchestration', 'query-reply'] as const) {
      expect(() =>
        fixture.asCaller(caller, () =>
          writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', kind)
        )
      ).toThrow('idle Claude composer')
      expect(() =>
        fixture.asCaller(caller, () =>
          writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', kind, {
            waitForSettlement: true
          })
        )
      ).toThrow('idle Claude composer')
    }
    const response = await fixture.dispatcher.dispatch(
      {
        id: 'send',
        authToken: '',
        method: 'terminal.send',
        params: { terminal: TERMINAL_HANDLE, text: 'fixture' }
      },
      { caller }
    )
    expect(response).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('idle Claude composer') }
    })
  }
  expect(fixture.write.mock.calls).toEqual([])
}

it('holds agent typing at a permission prompt', async () => {
  await refuses(PERMISSION_SCREEN)
})
it('holds agent typing at the MCP selection dialog', async () => {
  await refuses(MCP_SCREEN)
})
it('holds agent typing at the folder trust dialog', async () => {
  await refuses(TRUST_SCREEN)
})
it('holds agent typing at an unknown dialog', async () => {
  await refuses(UNKNOWN_SCREEN)
})
it('holds agent typing while Claude works even with a composer', async () => {
  await refuses(claudeInputScreen(), 'working')
})

it('holds agent typing without a status row', async () => {
  fixture.rows.length = 0
  expect(() =>
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving')
    )
  ).toThrow('idle Claude composer')
  expect(fixture.write.mock.calls).toEqual([])
})

it('holds agent typing at a stale or restored idle row', async () => {
  fixture.status('done', 31 * 60_000)
  expect(() =>
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving')
    )
  ).toThrow('idle Claude composer')
  fixture.status()
  fixture.rows[0]!.restoredUnconfirmed = true
  expect(() =>
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving')
    )
  ).toThrow('idle Claude composer')
  expect(fixture.write.mock.calls).toEqual([])
})

it('holds agent typing when the screen is unreadable or still catching up', async () => {
  await fixture.screen('')
  expect(() =>
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving')
    )
  ).toThrow('idle Claude composer')
  await fixture.screen(claudeInputScreen())
  fixture.paint(PERMISSION_SCREEN.join('\r\n'))
  expect(() =>
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving')
    )
  ).toThrow('idle Claude composer')
  expect(fixture.write.mock.calls).toEqual([])
})

it('uses the latest status instead of an older idle row', async () => {
  const older = { ...fixture.rows[0]!, receivedAt: Date.now() - 1000 }
  fixture.status('working')
  fixture.rows.unshift(older)
  expect(() =>
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving')
    )
  ).toThrow('idle Claude composer')
  fixture.status()
  expect(
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'ready', 'driving')
    )
  ).toBe(true)
  expect(fixture.write.mock.calls).toEqual([[PTY_ID, 'ready']])
})

it('records agent input stamps only for admitted bot CLI bytes', async () => {
  await refuses(PERMISSION_SCREEN)
  expect(fixture.runtime.terminalRunFacts.readInputStamp(PTY_ID)).toBeUndefined()
  await fixture.screen(claudeInputScreen())
  expect(
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'local', 'driving')
    )
  ).toBe(true)
  expect(fixture.runtime.terminalRunFacts.readInputStamp(PTY_ID)).toEqual({ by: 'agent' })
  await expect(
    fixture.asCaller(REMOTE, async () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'remote', 'driving', {
        waitForSettlement: true
      })
    )
  ).resolves.toEqual({ outcome: 'accepted' })
  expect(fixture.runtime.terminalRunFacts.readInputStamp(PTY_ID)).toEqual({
    by: 'agent',
    deviceId: 'agent-device'
  })
  expect(fixture.write.mock.calls).toEqual([
    [PTY_ID, 'local'],
    [PTY_ID, 'remote']
  ])
})

it('retains the agent caller when a binary frame arrives later', async () => {
  let callback: ((frame: TerminalStreamFrame) => void) | undefined
  let delivery: ReturnType<typeof sendTerminalStreamInput> | undefined
  runWithActiveRpcContext(
    {
      ...fixture.context(REMOTE),
      registerBinaryStreamHandler: (_id, handler) => {
        callback = handler
        return () => {}
      }
    },
    (context) => {
      context.registerBinaryStreamHandler!(1, () => {
        delivery = sendTerminalStreamInput(fixture.runtime, {
          terminal: TERMINAL_HANDLE,
          text: 'stream',
          client: undefined,
          isMobile: false
        })
      })
    }
  )
  await fixture.screen(PERMISSION_SCREEN)
  const frame = {
    opcode: TerminalStreamOpcode.Input,
    streamId: 1,
    seq: 0,
    payload: new TextEncoder().encode('stream')
  }
  callback!(frame)
  await expect(delivery).resolves.toBe('rejected')
  expect(fixture.write.mock.calls).toEqual([])
  await fixture.screen(claudeInputScreen())
  callback!(frame)
  await expect(delivery).resolves.toBe('delivered')
  expect(fixture.write.mock.calls).toEqual([[PTY_ID, 'stream']])
  expect(fixture.runtime.terminalRunFacts.readInputStamp(PTY_ID)).toEqual({
    by: 'agent',
    deviceId: 'agent-device'
  })
})

it('keeps owner window and internal input available at an open prompt', async () => {
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
  await refuses(PERMISSION_SCREEN)
  const windowInput = createPtyWriteInput({ runtime: fixture.runtime })
  expect(
    await windowInput.writePtyInputAccepted({ id: PTY_ID, data: 'owner', inputKind: 'driving' })
  ).toBe(true)
  expect(() =>
    writePtyFromRuntimeController(fixture.deps, PTY_ID, 'internal', 'orchestration')
  ).not.toThrow()
  expect(fixture.write.mock.calls).toEqual([
    [PTY_ID, 'owner'],
    [PTY_ID, 'internal']
  ])
  expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(true)
})

it('records bot permission hooks and holds input until the matching request ends', async () => {
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
  expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(true)
  expect(() =>
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving')
    )
  ).toThrow('idle Claude composer')
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUse', 'other-tool'))
  expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(true)
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUse'))
  expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(false)
  expect(
    fixture.asCaller(LOCAL, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'ready', 'driving')
    )
  ).toBe(true)
  expect(fixture.write.mock.calls).toEqual([[PTY_ID, 'ready']])
})

it('keeps emulator query replies internal during an agent call at a prompt', async () => {
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
  await fixture.screen(PERMISSION_SCREEN)
  markHiddenRendererPty(PTY_ID)
  try {
    await fixture.asCaller(LOCAL, async () => {
      fixture.runtime.onPtyData(PTY_ID, '\x1b[5n', fixture.runtime.getPtyOutputSequence(PTY_ID) + 1)
      await fixture.runtime.serializeMainTerminalBuffer(PTY_ID)
    })
    expect(fixture.write.mock.calls).toEqual([[PTY_ID, '\x1b[0n']])
    expect(fixture.runtime.terminalRunFacts.readInputStamp(PTY_ID)).toBeUndefined()
    expect(fixture.runtime.botCliApprovals.hasOpenApproval(PANE_KEY)).toBe(true)
  } finally {
    clearHiddenRendererPtyDeliveryState(PTY_ID)
  }
})
