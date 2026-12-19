// @orca-isolated-worker -- Real hook ingress, PTY screens and MCP mailbox reads.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer, agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../agent-hooks/server/testing/server.test-fixtures'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import type {
  PtyProviderBufferSnapshot,
  PtyProviderBufferSnapshotOptions
} from '../providers/pty/provider-contract'
import { parseVisibleSnapshot } from '../runtime/terminal/output/provider-composer-snapshot'
import { readTerminalComposerTypedText } from '../../shared/terminal/input/terminal-composer-draft'
import { botCliMailboxFixture, settled } from './bot-cli-mailbox.test-fixture'
import { PANE_KEY, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { capturedClaudeScreen } from './bot-cli-claude-2.1.337.test-fixture'
import { claudeInputScreen } from './bot-cli-input-screen.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { homeAsk } from './bot-home-senders.test-fixture'
import { readBotCliMailComposerText } from '../runtime/terminal/input/bot-cli-mail-composer'
import { registerBoundPty } from '../runtime/terminal/layout/bind-first-pane.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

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

async function hook(hookEventName: string, prompt?: string) {
  const response = await settled(
    postHookEvent(
      server,
      buildBody(
        {
          hook_event_name: hookEventName,
          session_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          cwd: fixture.root,
          permission_mode: 'default',
          ...(prompt ? { prompt } : {})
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
// ast-grep-ignore: test-no-real-time-wait -- This timer is fake; settled() paces the real DB worker.
const pace = (ms = 10_000) => settled(new Promise((resolve) => setTimeout(resolve, ms)))
const suggestion = () => capturedClaudeScreen('idleWithSuggestion')
const colourSuggestion = () => capturedClaudeScreen('idleWithColourSuggestion')
const pointerWrites = () =>
  fixture.write.mock.calls.filter(([, data]) => data.includes('Orca mail:'))
const enterWrites = () => fixture.write.mock.calls.filter(([, data]) => data === '\r')

async function idle(screen = suggestion()) {
  expect(await ownerWrite('Previous task\r')).toBe(true)
  await hook('UserPromptSubmit', 'Previous task')
  await hook('Stop')
  expect(fixture.rows[0]?.state).toBe('done')
  await settled(fixture.screen(screen))
  fixture.write.mockClear()
}

async function sendMail() {
  await settled(homeAsk(fixture))
  await pace()
}

async function expectDeliveredAndRead(enters = 1) {
  expect(pointerWrites()).toEqual([
    [PTY_ID, '\nOrca mail: use mcp__orca__read_message with messageId for each: msg_home_ask.\n']
  ])
  expect(enterWrites()).toHaveLength(enters)
  expect(fixture.db.getMessageById('msg_home_ask')).toMatchObject({
    delivered_at: expect.any(String),
    read: 0
  })
  fixture.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await pace()
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(enters)
  await hook('UserPromptSubmit', 'Read Orca mail')
  expect((await settled(fixture.read('msg_home_ask'))).isError).not.toBe(true)
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
}

async function expectDeferred() {
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toEqual([])
  expect(fixture.db.getMessageById('msg_home_ask')).toMatchObject({
    delivered_at: null,
    read: 0,
    pointer_enter_pending: 2
  })
  expect(fixture.runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(true)
}

function reattachProvider(screen = suggestion(), ptyId = PTY_ID) {
  const runtime = fixture.runtime
  const sequence = runtime.getPtyOutputSequence(ptyId)
  let currentScreen = screen
  const capture = vi.fn(
    async (
      _ptyId: string,
      options?: PtyProviderBufferSnapshotOptions
    ): Promise<PtyProviderBufferSnapshot | null> => {
      const snapshot = {
        data: currentScreen,
        cols: 240,
        rows: 40,
        seq: sequence,
        source: 'headless' as const,
        alternateScreen: false
      }
      if (!options?.visibleProjection) {
        return snapshot
      }
      const { lines, draft, tailRows } = await parseVisibleSnapshot(snapshot)
      return { ...snapshot, data: '', visibleProjection: { lines, draft, tailRows } }
    }
  )
  runtime['providerSnapshotPreferredPtys'].add(ptyId)
  runtime['ptyController']!.serializeProviderBuffer = capture
  runtime['ptyController']!.supportsVisibleProjectionSnapshot = () => true
  runtime['ptyController']!.hasRendererSerializer = () => false
  const renderer = vi.fn(async () => null)
  runtime['ptyController']!.serializeBuffer = renderer
  fixture.write.mockImplementation((_ptyId, data) => {
    if (data.includes('Orca mail:')) {
      currentScreen = claudeInputScreen(data.trim(), false)
    } else if (data === '\r') {
      currentScreen = screen
    }
    return true
  })
  return {
    capture,
    renderer,
    sequence,
    setScreen: (screen: string) => {
      currentScreen = screen
    }
  }
}

it('delivers and reads fresh idle bot CLI mail once through a dim suggestion', async () => {
  await idle()
  await sendMail()
  await expectDeliveredAndRead()
})

it('delivers and reads bot CLI mail once through a dim suggestion after 31 idle minutes', async () => {
  await idle()
  const row = fixture.rows[0]!
  vi.setSystemTime((row.evidenceObservedAt ?? row.receivedAt) + 31 * 60_000)
  await settled(fixture.screen(suggestion()))
  await sendMail()
  await expectDeliveredAndRead()
})

it('holds bot CLI mail when drop it is undimmed owner text', async () => {
  await idle()
  expect(await ownerWrite('drop it')).toBe(true)
  await settled(fixture.screen(claudeInputScreen('drop it', false)))
  fixture.write.mockClear()
  await sendMail()
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById('msg_home_ask')).toMatchObject({ delivered_at: null, read: 0 })
})

it('defers bot CLI Enter when lost pointer text leaves only a dim suggestion', async () => {
  await idle(claudeInputScreen('', false))
  fixture.write.mockImplementation(() => {
    fixture.paint(suggestion())
    return true
  })
  await sendMail()
  await expectDeferred()
})

it('defers bot CLI Enter when lost pointer text leaves an empty composer', async () => {
  await idle(claudeInputScreen('', false))
  fixture.write.mockImplementation(() => true)
  await sendMail()
  await expectDeferred()
})

it('never submits a dim suggestion that spells the staged bot CLI pointer', async () => {
  await idle(claudeInputScreen('', false))
  fixture.write.mockImplementation((_ptyId, data) => {
    if (data.includes('Orca mail:')) {
      fixture.paint(suggestion().replace('drop it', data.trim()))
    }
    return true
  })
  await sendMail()
  await expectDeferred()
  expect(
    fixture.runtime['verifyDeferredMailPointerInComposer'](PTY_ID, pointerWrites()[0]![1])
  ).toBe('missing')
})

it('delivers bot CLI mail through a serialized provider suggestion after reattachment', async () => {
  await idle()
  const runtime = fixture.runtime
  const provider = reattachProvider()
  await settled(runtime['catchUpTrustedScreen'](PTY_ID))
  expect(provider.capture.mock.calls.map(([, options]) => options)).toEqual([
    { scrollbackRows: 0, visibleProjection: true }
  ])
  expect(runtime['readCurrentProviderVisibleState'](PTY_ID)?.composerContext).toBeUndefined()
  await sendMail()
  await expectDeliveredAndRead()
  const context = runtime['readCurrentProviderVisibleState'](PTY_ID)?.composerContext
  expect(context?.rawAfterCursor.trim()).toBe('drop it')
  expect(context?.afterCursor.trim()).toBe('')
  expect(readTerminalComposerTypedText(context)).toBe('')
  expect(runtime['readWholeScreenModel'](PTY_ID)).toBeNull()
  expect(runtime.getPtyOutputSequence(PTY_ID)).toBe(provider.sequence)
  expect(provider.renderer).not.toHaveBeenCalled()
})

it('holds reattached bot CLI mail over undimmed owner text without a mounted tab', async () => {
  await idle()
  expect(await ownerWrite('drop it')).toBe(true)
  const provider = reattachProvider(claudeInputScreen('drop it', false))
  fixture.write.mockClear()
  await sendMail()
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById('msg_home_ask')).toMatchObject({ delivered_at: null, read: 0 })
  expect(provider.renderer).not.toHaveBeenCalled()
})

it('defers reattached bot CLI Enter when the post-write capture still shows only a dim suggestion', async () => {
  await idle()
  const provider = reattachProvider()
  fixture.write.mockImplementation(() => true)
  await sendMail()
  await expectDeferred()
  expect(
    provider.capture.mock.calls.filter(([, options]) => !options?.visibleProjection).length
  ).toBeGreaterThanOrEqual(2)
  expect(provider.renderer).not.toHaveBeenCalled()
})

it('keeps visible-projection reads for a reattached non-bot terminal', async () => {
  const runtime = fixture.runtime
  const ptyId = 'ordinary-provider-terminal'
  runtime.registerPty(ptyId, 'folder:w1')
  const provider = reattachProvider(claudeInputScreen('', false), ptyId)
  await settled(runtime['catchUpTrustedScreen'](ptyId, true))
  expect(provider.capture.mock.calls.map(([, options]) => options)).toEqual([
    { scrollbackRows: 0, visibleProjection: true }
  ])
  expect(provider.renderer).not.toHaveBeenCalled()
  await settled(runtime.onPtyExit(ptyId, 0))
})

it('holds reattached bot CLI mail when the styled provider capture is missing', async () => {
  await idle()
  const provider = reattachProvider()
  provider.capture.mockResolvedValue(null)
  await sendMail()
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById('msg_home_ask')).toMatchObject({ delivered_at: null, read: 0 })
})

it('holds reattached bot CLI mail when newer output outdates the styled capture', async () => {
  await idle()
  const provider = reattachProvider()
  await settled(fixture.runtime['catchUpTrustedScreen'](PTY_ID, true))
  expect(await ownerWrite('drop it')).toBe(true)
  fixture.paint(claudeInputScreen('drop it', false))
  provider.capture.mockResolvedValue(null)
  fixture.write.mockClear()
  await sendMail()
  expect(fixture.write.mock.calls).toEqual([])
  expect(fixture.db.getMessageById('msg_home_ask')).toMatchObject({ delivered_at: null, read: 0 })
})

it('rejects a styled bot CLI capture from a prior lifecycle generation', async () => {
  await idle()
  const provider = reattachProvider()
  const frame = await provider.capture(PTY_ID, { scrollbackRows: 0 })
  const pending = Promise.withResolvers<PtyProviderBufferSnapshot | null>()
  provider.capture.mockReturnValueOnce(pending.promise)
  const read = fixture.runtime['captureProviderVisibleState'](PTY_ID, true)
  fixture.runtime['advancePtyLifecycleGeneration'](PTY_ID)
  pending.resolve(frame)
  expect(await settled(read)).toBeNull()
  expect(fixture.runtime['readCurrentProviderVisibleState'](PTY_ID)).toBeNull()
  expect(fixture.write.mock.calls).toEqual([])
})

it('rejects a pre-write bot CLI capture that lands after the pointer write', async () => {
  await idle()
  const runtime = fixture.runtime
  const provider = reattachProvider()
  await settled(runtime['catchUpTrustedScreen'](PTY_ID, true))
  const frame = await provider.capture(PTY_ID, { scrollbackRows: 0 })
  const pending = Promise.withResolvers<PtyProviderBufferSnapshot | null>()
  provider.capture.mockReturnValueOnce(pending.promise)
  const read = runtime['captureProviderVisibleState'](PTY_ID, true)
  try {
    await sendMail()
    await expectDeliveredAndRead()
    await hook('Stop')
    expect(await ownerWrite('drop it')).toBe(true)
    provider.setScreen(claudeInputScreen('drop it', false))
    await settled(runtime['captureProviderVisibleState'](PTY_ID, true))
    pending.resolve(frame)
    await pace(100)
    expect(runtime.readBotCliInputHold(PTY_ID, 'mail-text')).toBe('prompt')
    expect(await settled(read)).toBeNull()
  } finally {
    pending.resolve(frame)
    await settled(read)
  }
})

it('keeps agent RPC input strict when a bot CLI composer shows a dim suggestion', async () => {
  await idle()
  const response = await settled(
    fixture.dispatcher.dispatch(
      {
        id: 'suggestion-agent-write',
        authToken: '',
        method: 'terminal.send',
        params: { terminal: TERMINAL_HANDLE, text: 'Agent draft' }
      },
      { caller: { kind: 'local-cli' } }
    )
  )
  expect(response).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('idle Claude composer') }
  })
  expect(fixture.write.mock.calls).toEqual([])
})

it('finishes bot CLI submission when a dim suggestion returns after Enter', async () => {
  await idle(claudeInputScreen('', false))
  fixture.setAfterEnter(() => fixture.paint(suggestion()))
  await sendMail()
  await expectDeliveredAndRead()
})

it('finishes bot CLI submission when a dim suggestion spells the prior pointer', async () => {
  await idle(claudeInputScreen('', false))
  fixture.setAfterEnter(() => {
    fixture.paint(suggestion().replace('drop it', pointerWrites()[0]![1].trim()))
  })
  await sendMail()
  await expectDeliveredAndRead()
})

it('retries only the typed bot CLI pointer before a dim suggestion returns', async () => {
  await idle(claudeInputScreen('', false))
  fixture.setAfterEnter(() => {
    if (enterWrites().length === 2) {
      fixture.paint(suggestion())
    }
  })
  await sendMail()
  await expectDeliveredAndRead(2)
})

it('delivers fresh idle bot CLI mail through the captured colour suggestion', async () => {
  await idle(colourSuggestion())
  await sendMail()
  await expectDeliveredAndRead()
})

it('delivers bot CLI mail through the colour suggestion after 31 idle minutes', async () => {
  await idle(colourSuggestion())
  const row = fixture.rows[0]!
  vi.setSystemTime((row.evidenceObservedAt ?? row.receivedAt) + 31 * 60_000)
  await settled(fixture.screen(colourSuggestion()))
  await sendMail()
  await expectDeliveredAndRead()
})

it('delivers reattached bot CLI mail through a colour ANSI capture without output or a mounted tab', async () => {
  await idle(colourSuggestion())
  const provider = reattachProvider(colourSuggestion())
  provider.setScreen(colourSuggestion())
  await sendMail()
  await expectDeliveredAndRead()
  expect(fixture.runtime['readWholeScreenModel'](PTY_ID)).toBeNull()
  expect(fixture.runtime.getPtyOutputSequence(PTY_ID)).toBe(provider.sequence)
  expect(provider.renderer).not.toHaveBeenCalled()
})

it('holds default-colour owner text with the cursor moved to the input start', async () => {
  await idle()
  expect(await ownerWrite('drop it\x01')).toBe(true)
  await settled(fixture.screen(`${claudeInputScreen('drop it', false)}\x1b[26;3H`))
  fixture.write.mockClear()
  await sendMail()
  expect(fixture.write.mock.calls).toEqual([])
})

it('holds colour owner text with the cursor after the text', async () => {
  await idle()
  expect(await ownerWrite('drop it')).toBe(true)
  await settled(fixture.screen(`${colourSuggestion()}\x1b[5;10H`))
  fixture.write.mockClear()
  await sendMail()
  expect(fixture.write.mock.calls).toEqual([])
})

it('holds a typed prefix before a grey completion', async () => {
  await idle()
  expect(await ownerWrite('dr')).toBe(true)
  await settled(
    fixture.screen(
      `${colourSuggestion().replace('\x1b[38;2;110;113;113mdr', 'dr\x1b[38;2;110;113;113m')}\x1b[5;5H`
    )
  )
  expect(
    readBotCliMailComposerText(
      fixture.runtime['readWholeScreenModel'](PTY_ID)?.emulator.getCursorLineContext()
    )
  ).toBe('dr')
  fixture.write.mockClear()
  await sendMail()
  expect(fixture.write.mock.calls).toEqual([])
})

it('delivers bot CLI mail when every continuation cell is coloured or dim', async () => {
  await idle(
    colourSuggestion().replace('drop it\x1b[39m', 'drop\r\n  it\x1b[39m\r\n  \x1b[2mnow\x1b[22m')
  )
  await sendMail()
  await expectDeliveredAndRead()
})

it('holds default foreground later in a coloured continuation row', async () => {
  await idle()
  expect(await ownerWrite('drop\nit now\x01')).toBe(true)
  await settled(
    fixture.screen(colourSuggestion().replace('drop it\x1b[39m', 'drop\r\n  it\x1b[39m now'))
  )
  fixture.write.mockClear()
  await sendMail()
  expect(fixture.write.mock.calls).toEqual([])
})

it('defers Enter when lost pointer text leaves only the colour suggestion', async () => {
  await idle(claudeInputScreen('', false))
  fixture.write.mockImplementation(() => {
    fixture.paint(colourSuggestion())
    return true
  })
  await sendMail()
  await expectDeferred()
})

it('never accepts a colour suggestion spelling the pointer as typed mail', async () => {
  await idle(claudeInputScreen('', false))
  fixture.write.mockImplementation((_ptyId, data) => {
    if (data.includes('Orca mail:')) {
      fixture.paint(colourSuggestion().replace('drop it', data.trim()))
    }
    return true
  })
  await sendMail()
  await expectDeferred()
  expect(
    fixture.runtime['verifyDeferredMailPointerInComposer'](PTY_ID, pointerWrites()[0]![1])
  ).toBe('missing')
})

it('keeps agent RPC input strict over the colour suggestion', async () => {
  await idle(colourSuggestion())
  const response = await settled(
    fixture.dispatcher.dispatch(
      {
        id: 'colour-agent-write',
        authToken: '',
        method: 'terminal.send',
        params: { terminal: TERMINAL_HANDLE, text: 'Agent draft' }
      },
      { caller: { kind: 'local-cli' } }
    )
  )
  expect(response).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('idle Claude composer') }
  })
  expect(fixture.write.mock.calls).toEqual([])
})

it('keeps shared reads and provider requests unchanged for a non-bot colour suggestion', async () => {
  const runtime = fixture.runtime
  const ptyId = 'ordinary-colour-terminal'
  runtime.registerPty(ptyId, 'folder:w1')
  await settled(fixture.screen(colourSuggestion(), ptyId))
  const context = runtime['readWholeScreenModel'](ptyId)?.emulator.getCursorLineContext()
  expect(context?.afterCursor.trim()).toBe('drop it')
  expect(context?.rawAfterCursor.trim()).toBe('drop it')
  expect(readTerminalComposerTypedText(context)).toBe('drop it')
  expect(fixture.runtime['ptyDeliveryHold'](ptyId)).toBe('draft')
  const provider = reattachProvider(colourSuggestion(), ptyId)
  await settled(runtime['catchUpTrustedScreen'](ptyId, true))
  expect(provider.capture.mock.calls.map(([, options]) => options)).toEqual([
    { scrollbackRows: 0, visibleProjection: true }
  ])
  await settled(runtime.onPtyExit(ptyId, 0))
})

async function restartWaitingHome(recordAfterTerminal = false, keepHome = true) {
  await idle(claudeInputScreen('owner draft', false))
  await sendMail()
  expect(pointerWrites()).toEqual([])
  expect(fixture.db.getMessageById('msg_home_ask')?.delivered_at).toBeNull()
  const lastTitle = fixture.runtime['ptysById'].get(PTY_ID)?.lastOscTitle ?? undefined
  fixture.runtime['clearDeliveryRecheck'](PTY_ID)
  fixture.runtime.stopBotCliHomeLifecycle()
  fixture.markers.set(PTY_ID, { paneKey: PANE_KEY })
  if (!keepHome) {
    fixture.profile.saveBot!({ ...fixture.bot, home: undefined, chatSessionId: null })
  }
  if (recordAfterTerminal) {
    setStructuredAgentSessionHost(null)
  }
  const restarted = await fixture.restart()
  fixture = { ...fixture, runtime: restarted.runtime, write: restarted.write, read: restarted.read }
  const runtime = restarted.runtime
  runtime.registerPreAllocatedHandleForPty(PTY_ID, TERMINAL_HANDLE)
  await pace(100)
  const provider = reattachProvider(suggestion())
  const [tabId, leafId] = PANE_KEY.split(':')
  registerBoundPty(runtime, PTY_ID, 'folder:w1', null, {
    tabId,
    leafId,
    incarnationId: 'mailbox-incarnation',
    providerReattachLaunchIdentity: { incarnationId: 'mailbox-incarnation', launchAgent: 'claude' },
    reattach: {}
  })
  runtime.seedTerminalRestoreTail(PTY_ID, { lastTitle })
  vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockImplementation((pane) =>
    server.readRestoredAgentStatus(pane)
  )
  if (recordAfterTerminal) {
    await pace(3_000)
    setStructuredAgentSessionHost(fixture.host)
  }
  await pace()
  expect(provider.renderer).not.toHaveBeenCalled()
  expect(runtime.getPtyOutputSequence(PTY_ID)).toBe(provider.sequence)
  return restarted
}

it('retries waiting bot CLI Home mail after runtime restart without a new hook or mail', async () => {
  await restartWaitingHome()
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
  expect((await settled(fixture.read('msg_home_ask'))).isError).not.toBe(true)
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
  await pace()
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
})

it('retries waiting bot CLI Home mail when the session store returns after terminal reattachment', async () => {
  await restartWaitingHome(true)
  expect(pointerWrites()).toHaveLength(1)
  expect(enterWrites()).toHaveLength(1)
  expect((await settled(fixture.read('msg_home_ask'))).isError).not.toBe(true)
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
})

it('does not retry waiting mail on reattachment of a bot CLI session that is not Home', async () => {
  await restartWaitingHome(true, false)
  expect(pointerWrites()).toEqual([])
  expect(enterWrites()).toEqual([])
})
