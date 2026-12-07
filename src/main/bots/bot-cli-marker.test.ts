// @orca-isolated-worker -- This suite owns the session store and recording PTY provider.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliInputFixture, PANE_KEY, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { claudeInputScreen } from './bot-cli-input-screen.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  writePtyFromRuntimeController,
  resizePtyFromRuntimeController
} from '../ipc/pty/runtime/operations'
import {
  killPtyFromRuntimeController,
  stopAndWaitPtyFromRuntimeController
} from '../ipc/pty/runtime/kill'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import {
  markHiddenRendererPty,
  clearHiddenRendererPtyDeliveryState
} from '../ipc/pty/delivery/pty-hidden-delivery-gate'
import { runWithActiveRpcContext } from '../runtime/rpc/callers/active-call'
import { sendTerminalStreamInput } from '../runtime/rpc/methods/terminal/terminal-input-delivery'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type { BotShareCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import {
  TerminalStreamOpcode,
  type TerminalStreamFrame
} from '../../shared/terminal/stream/terminal-stream-protocol'
import {
  TAB_ID,
  WORKTREE_ID
} from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
beforeEach(async () => {
  fixture = await botCliInputFixture()
})
afterEach(async () => {
  await fixture?.close()
})
const SCOPES: BotShareCallerScope[] = [
  { kind: 'bot-share', botId: 'bot-fixture', accountId: 'teammate' },
  { kind: 'bot-share', botId: 'bot-fixture', accountId: 'teammate', workspaceTier: true }
]
const TEAMMATES: RpcCallerIdentity[] = [
  { kind: 'desktop' },
  { kind: 'paired-device', deviceId: 'teammate' }
]
const AGENTS: RpcCallerIdentity[] = [
  { kind: 'local-cli' },
  { kind: 'paired-device', deviceId: 'agent', agent: true }
]

function markWithoutStore() {
  fixture.markers.set(PTY_ID, { paneKey: PANE_KEY })
  setStructuredAgentSessionHost(null)
}

it('refuses marked bot teammate mutations at both tiers before its record loads', async () => {
  markWithoutStore()
  for (const scope of SCOPES) {
    for (const caller of TEAMMATES) {
      const send = await fixture.dispatcher.dispatch(
        {
          id: 'send',
          authToken: '',
          method: 'terminal.send',
          params: { terminal: TERMINAL_HANDLE, text: 'blocked', enter: true }
        },
        { caller, callerScope: scope }
      )
      expect(send.ok).toBe(false)
      for (const write of [
        () => writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', 'driving'),
        () =>
          writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', 'query-reply', {
            waitForSettlement: true
          }),
        () => resizePtyFromRuntimeController(fixture.deps, PTY_ID, 90, 25),
        () => killPtyFromRuntimeController(fixture.deps, PTY_ID)
      ]) {
        expect(() => fixture.asCaller(caller, () => write(), scope)).toThrow('watch-only')
      }
      await expect(
        fixture.asCaller(
          caller,
          () => stopAndWaitPtyFromRuntimeController(fixture.deps, PTY_ID),
          scope
        )
      ).rejects.toThrow('watch-only')
    }
  }
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.resize.mock.calls).toEqual([])
  expect(fixture.kill.mock.calls).toEqual([])
  expect(fixture.runtime.isPtyStopRequested(PTY_ID)).toBe(false)
})

it('refuses marked bot pane tab and layout closes before its record loads', async () => {
  markWithoutStore()
  for (const scope of SCOPES) {
    for (const close of [
      () => fixture.runtime.closeTerminal(TERMINAL_HANDLE),
      () => fixture.runtime.closeTerminalTab(TERMINAL_HANDLE),
      () =>
        fixture.runtime.applyLayoutCommand({
          type: 'closeTabs',
          workspace: WORKTREE_ID,
          tabIds: [TAB_ID]
        })
    ]) {
      await expect(fixture.asCaller(TEAMMATES[1]!, () => close(), scope)).rejects.toThrow(
        'watch-only'
      )
    }
  }
  expect(fixture.runtime.resolveLeafForHandle(TERMINAL_HANDLE)?.ptyId).toBe(PTY_ID)
  expect(fixture.kill.mock.calls).toEqual([])
})

it('refuses delayed teammate binary input on a marked bot without its store', async () => {
  markWithoutStore()
  for (const scope of SCOPES) {
    let callback: ((frame: TerminalStreamFrame) => void) | undefined
    let delivery: ReturnType<typeof sendTerminalStreamInput> | undefined
    runWithActiveRpcContext(
      {
        ...fixture.context(TEAMMATES[1]!, scope),
        registerBinaryStreamHandler: (_id, handler) => {
          callback = handler
          return () => {}
        }
      },
      (context) =>
        context.registerBinaryStreamHandler!(1, (frame) => {
          delivery = sendTerminalStreamInput(fixture.runtime, {
            terminal: TERMINAL_HANDLE,
            text: new TextDecoder().decode(frame.payload),
            client: undefined,
            isMobile: false
          })
        })
    )
    callback!({
      opcode: TerminalStreamOpcode.Input,
      streamId: 1,
      seq: 0,
      payload: new TextEncoder().encode('blocked\r')
    })
    await expect(delivery).resolves.toBe('rejected')
  }
  expect(fixture.write.mock.calls).toEqual([])
})

it('refuses every agent input kind on a marked bot while its store is unavailable', async () => {
  markWithoutStore()
  for (const caller of AGENTS) {
    const response = await fixture.dispatcher.dispatch(
      {
        id: 'send',
        authToken: '',
        method: 'terminal.send',
        params: { terminal: TERMINAL_HANDLE, text: 'blocked', enter: true }
      },
      { caller }
    )
    expect(response.ok).toBe(false)
    for (const kind of ['driving', 'orchestration', 'query-reply'] as const) {
      expect(() =>
        fixture.asCaller(caller, () =>
          writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', kind)
        )
      ).toThrow('idle Claude composer')
      expect(() =>
        fixture.asCaller(caller, () =>
          writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', kind, {
            waitForSettlement: true
          })
        )
      ).toThrow('idle Claude composer')
    }
  }
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  expect(fixture.write.mock.calls).toEqual([])
})

it('refuses agent input on a marked bot even before the runtime is installed', () => {
  markWithoutStore()
  for (const caller of AGENTS) {
    expect(() =>
      fixture.asCaller(caller, () =>
        writePtyFromRuntimeController({ runtime: undefined }, PTY_ID, 'blocked', 'driving')
      )
    ).toThrow('idle Claude composer')
  }
  expect(fixture.write.mock.calls).toEqual([])
})

it('keeps marked bot holds when listing records throws and still accepts owner input', async () => {
  fixture.markers.set(PTY_ID, { paneKey: PANE_KEY })
  vi.spyOn(fixture.store, 'listRecords').mockImplementation(() => {
    throw new Error('store is opening')
  })
  expect(() => fixture.runtime.readBotCliInputHold(PTY_ID)).not.toThrow()
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  for (const scope of SCOPES) {
    expect(() =>
      fixture.asCaller(
        TEAMMATES[1]!,
        () => writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', 'driving'),
        scope
      )
    ).toThrow('watch-only')
  }
  expect(() =>
    fixture.asCaller(AGENTS[0]!, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', 'driving')
    )
  ).toThrow('idle Claude composer')
  const windowInput = createPtyWriteInput({ runtime: fixture.runtime })
  expect(
    await windowInput.writePtyInputAccepted({ id: PTY_ID, data: 'owner', inputKind: 'driving' })
  ).toBe(true)
  expect(fixture.write.mock.calls).toEqual([[PTY_ID, 'owner']])
})

it('passes owner input and internal emulator replies on a marked bot without its store', async () => {
  markWithoutStore()
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  const windowInput = createPtyWriteInput({ runtime: fixture.runtime })
  expect(
    await windowInput.writePtyInputAccepted({ id: PTY_ID, data: 'owner', inputKind: 'driving' })
  ).toBe(true)
  markHiddenRendererPty(PTY_ID)
  try {
    await fixture.asCaller(AGENTS[0]!, async () => {
      fixture.runtime.onPtyData(PTY_ID, '\x1b[5n', fixture.runtime.getPtyOutputSequence(PTY_ID) + 1)
      await fixture.runtime.serializeMainTerminalBuffer(PTY_ID)
    })
    expect(fixture.write.mock.calls).toEqual([
      [PTY_ID, 'owner'],
      [PTY_ID, '\x1b[0n']
    ])
    expect(fixture.runtime.terminalRunFacts.readInputStamp(PTY_ID)).toBeUndefined()
  } finally {
    clearHiddenRendererPtyDeliveryState(PTY_ID)
  }
})

it('uses normal bot input rules as soon as the marked session record becomes readable', async () => {
  markWithoutStore()
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  setStructuredAgentSessionHost(fixture.host)
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBeNull()
  expect(
    fixture.asCaller(AGENTS[0]!, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'ready', 'driving')
    )
  ).toBe(true)
  fixture.status('working')
  expect(() =>
    fixture.asCaller(AGENTS[0]!, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', 'driving')
    )
  ).toThrow('idle Claude composer')
  fixture.status()
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PermissionRequest'))
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  fixture.runtime.terminalWorkerApprovals.observe(fixture.event('PostToolUse'))
  await fixture.screen(claudeInputScreen())
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBeNull()
  for (const scope of SCOPES) {
    expect(() =>
      fixture.asCaller(
        TEAMMATES[1]!,
        () => writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', 'driving'),
        scope
      )
    ).toThrow('watch-only')
  }
  expect(fixture.write.mock.calls).toEqual([[PTY_ID, 'ready']])
})

it('leaves an unmarked PTY ordinary until its bot record becomes readable', () => {
  setStructuredAgentSessionHost(null)
  fixture.status('working')
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBeNull()
  for (const caller of [{ kind: 'desktop' } as const, AGENTS[0]!]) {
    expect(
      fixture.asCaller(caller, () =>
        writePtyFromRuntimeController(fixture.deps, PTY_ID, 'ordinary', 'driving')
      )
    ).toBe(true)
  }
  setStructuredAgentSessionHost(fixture.host)
  expect(fixture.runtime.readBotCliInputHold(PTY_ID)).toBe('prompt')
  expect(() =>
    fixture.asCaller(AGENTS[0]!, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'blocked', 'driving')
    )
  ).toThrow('idle Claude composer')
  fixture.status()
  expect(
    fixture.asCaller(AGENTS[0]!, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'ready', 'driving')
    )
  ).toBe(true)
  expect(fixture.write.mock.calls).toEqual([
    [PTY_ID, 'ordinary'],
    [PTY_ID, 'ordinary'],
    [PTY_ID, 'ready']
  ])
})
