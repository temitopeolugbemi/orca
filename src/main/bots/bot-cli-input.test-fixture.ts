import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi, type Mock } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  openTestAgentSessionRecordStore,
  openTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { mailboxLayoutStore } from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-layout-store.test-fixture'
import {
  createRuntime,
  PTY_ID,
  PANE_KEY,
  TERMINAL_HANDLE,
  WORKTREE_ID,
  isMailboxPointer
} from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import {
  writePtyFromRuntimeController,
  resizePtyFromRuntimeController
} from '../ipc/pty/runtime/operations'
import { killPtyFromRuntimeController } from '../ipc/pty/runtime/kill'
import type { PtyRuntimeControllerDeps } from '../ipc/pty/runtime/controller-deps'
import * as providers from '../ipc/pty/provider/registry'
import { ptyOwnership } from '../ipc/pty/provider/ownership-state'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { IPtyProvider } from '../providers/pty/provider-contract'
import type { BotCliPtyMarker } from '../daemon/protocol/daemon-pty-tool-grant'
import { WRITE_ACCEPTED } from '../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { claudeInputScreen } from './bot-cli-input-screen.test-fixture'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { TERMINAL_SEND_METHODS } from '../runtime/rpc/methods/terminal/terminal-send-method'
import { TERMINAL_QUERY_METHODS } from '../runtime/rpc/methods/terminal/terminal-query-methods'
import { TERMINAL_LIFECYCLE_METHODS } from '../runtime/rpc/methods/terminal/terminal-lifecycle-methods'
import { TERMINAL_SUBSCRIBE_METHODS } from '../runtime/rpc/methods/terminal/terminal-subscribe-method'
import { TERMINAL_MULTIPLEX_METHODS } from '../runtime/rpc/methods/terminal/terminal-multiplex-method'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import { runWithActiveRpcContext } from '../runtime/rpc/callers/active-call'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import * as profilePaths from '../orca-profiles/profile-storage-paths'
import {
  closeBotCliDbWorkers,
  installBotCliDbWorker,
  prepareBotCliDbWorker
} from './bot-cli-db.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), isPackaged: false },
  BrowserWindow: { fromId: () => null },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: () => null }
}))

// Re-export from the harness itself: the bun pool leaves a re-export of imported bindings undefined.
export {
  PTY_ID,
  PANE_KEY,
  TERMINAL_HANDLE
} from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'

export async function botCliInputFixture(
  options: {
    workspaceId?: string
    runtimeStore?: RuntimeStore
    host?: StructuredAgentSessionHost
  } = {}
) {
  const root = await mkdtemp(join(tmpdir(), 'bot-cli-input-'))
  vi.spyOn(profilePaths, 'getProfileUserDataPath').mockReturnValue(root)
  const store = options.host?.deps.store ?? (await openTestAgentSessionRecordStore(root))
  const sessionId = randomUUID()
  const now = Date.now()
  await store.founding.commit({
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: options.workspaceId ?? WORKTREE_ID,
      workspaceKind: 'folder'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: root },
    expectedFence: null,
    spawnToken: '',
    claimKeyId: 'input-fixture',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    cli: {
      botId: 'bot-fixture',
      ptyId: PTY_ID,
      paneKey: PANE_KEY,
      terminal: TERMINAL_HANDLE,
      startedAt: now - 4 * 60 * 60_000,
      endedAt: null,
      daemonInstance: 'daemon-fixture'
    },
    operation: {
      callerKey: 'fixture',
      operationId: mintAgentSessionOperationId(now),
      fingerprint: sessionId
    },
    now
  })
  // Input rules read the real record store without starting a provider host.
  const host =
    options.host ??
    ({
      deps: { store, journalDatabase: await openTestAgentSessionDatabase(root) }
    } as unknown as StructuredAgentSessionHost)
  setStructuredAgentSessionHost(host)
  vi.useFakeTimers({ fakeNodeBuiltins: true })
  const rows: AgentStatusIpcPayload[] = []
  const db = new OrchestrationDb(':memory:')
  prepareBotCliDbWorker(root)
  const { runtime, write: transportWrite } = await createRuntime(db, {
    store: options.runtimeStore ?? mailboxLayoutStore(),
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    size: { cols: 240, rows: 40 },
    getAgentStatusSnapshot: () => rows,
    getAgentStatusSnapshotForPane: (key) => rows.filter((row) => row.paneKey === key)
  })
  const write = transportWrite as Mock<(ptyId: string, data: string) => boolean>
  installBotCliDbWorker(runtime, root)
  let sequence = 0
  let echoPointers = false
  let afterEnter: (() => void) | undefined
  const paint = (body: string, ptyId = PTY_ID) => {
    runtime.onPtyData(ptyId, `\x1b[H\x1b[2J${body}`, ++sequence)
  }
  const screen = async (body: string | readonly string[], ptyId = PTY_ID) => {
    paint(typeof body === 'string' ? body : body.join('\r\n'), ptyId)
    await runtime.serializeMainTerminalBuffer(ptyId)
  }
  write.mockImplementation((ptyId: string, data: string) => {
    if (echoPointers && isMailboxPointer(data)) {
      paint(claudeInputScreen(data.trim(), false), ptyId)
    } else if (echoPointers && data === '\r') {
      if (afterEnter) {
        afterEnter()
      } else {
        paint(claudeInputScreen('', false), ptyId)
      }
    }
    return true
  })
  const resize = vi.fn()
  const kill = vi.fn((_ptyId: string) => undefined)
  const markers = new Map<string, BotCliPtyMarker>()
  // Only the PTY transport is substituted; all input and mailbox rules run unchanged.
  const provider = {
    getBotCliPtyMarkers: () => markers,
    write,
    writeWithSettlement: (ptyId: string, data: string) => {
      write(ptyId, data)
      return WRITE_ACCEPTED
    },
    resize,
    kill,
    hasPty: () => true,
    getForegroundProcess: async () => 'claude'
  } as unknown as IPtyProvider
  vi.spyOn(providers, 'getProviderForPty').mockReturnValue(provider)
  vi.spyOn(providers, 'tryGetProviderForPty').mockReturnValue(provider)
  vi.spyOn(providers, 'registeredPtyProviders').mockReturnValue([
    { provider, hostId: LOCAL_EXECUTION_HOST_ID }
  ])
  const previousOwner = ptyOwnership.get(PTY_ID)
  ptyOwnership.set(PTY_ID, LOCAL_EXECUTION_HOST_ID)
  // Spawn and window callbacks are unused by this recording transport.
  const deps = {
    runtime,
    getLocalPtyProviderStartupPromise: () => undefined,
    shutdownProviderAndDetectExit: async (_provider: IPtyProvider, ptyId: string) => {
      kill(ptyId)
      return true
    },
    finishPtyShutdown: () => null,
    retiredRejectedPtyIds: new Map()
  } as unknown as PtyRuntimeControllerDeps
  runtime.setPtyController({
    write: (pty, data, kind) => writePtyFromRuntimeController(deps, pty, data, kind),
    writeWithSettlement: (pty, data, kind) =>
      writePtyFromRuntimeController(deps, pty, data, kind, { waitForSettlement: true }),
    resize: (pty, cols, count) => resizePtyFromRuntimeController(deps, pty, cols, count),
    kill: (pty) => killPtyFromRuntimeController(deps, pty),
    getForegroundProcess: async () => 'claude',
    getSize: () => ({ cols: 240, rows: 40 }),
    hasPty: () => true
  })
  runtime.terminalRunFacts.recordSpawnCommit({ id: PTY_ID, incarnationId: 'mailbox-incarnation' })
  const status = (state: AgentStatusIpcPayload['state'] = 'done', age = 0) => {
    rows.splice(0, rows.length, {
      paneKey: PANE_KEY,
      terminalHandle: TERMINAL_HANDLE,
      connectionId: null,
      agentType: 'claude',
      state,
      prompt: '',
      receivedAt: Date.now() - age,
      stateStartedAt: Date.now() - age
    })
  }
  status()
  await runtime.listTerminals()
  await screen(claudeInputScreen())
  await vi.advanceTimersByTimeAsync(4_000)
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      ...TERMINAL_SEND_METHODS,
      ...TERMINAL_QUERY_METHODS,
      ...TERMINAL_LIFECYCLE_METHODS,
      ...TERMINAL_SUBSCRIBE_METHODS,
      ...TERMINAL_MULTIPLEX_METHODS
    ]
  })
  const context = (caller: RpcCallerIdentity, callerScope?: RpcCallerScope) => ({
    runtime,
    caller,
    callerScope
  })
  const asCaller = <T>(caller: RpcCallerIdentity, run: () => T, scope?: RpcCallerScope) =>
    runWithActiveRpcContext(context(caller, scope), run)
  const event = (hookEventName: string, toolUseId = 'tool-fixture'): AgentHookEventPayload => ({
    paneKey: PANE_KEY,
    connectionId: null,
    hookEventName,
    toolUseId,
    payload: {
      agentType: 'claude',
      state: hookEventName === 'PermissionRequest' ? 'waiting' : 'done',
      prompt: ''
    }
  })
  const message = () => {
    echoPointers = true
    const row = db.insertMessage({
      from: 'term_sender',
      to: TERMINAL_HANDLE,
      subject: 'Fixture notice',
      type: 'status',
      deliveryContract: 'current_delivery'
    })
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    return row
  }
  return {
    root,
    sessionId,
    host,
    markers,
    runtime,
    store,
    db,
    deps,
    rows,
    status,
    paint,
    screen,
    write,
    resize,
    kill,
    dispatcher,
    asCaller,
    context,
    event,
    message,
    echoPointers: () => {
      echoPointers = true
    },
    setAfterEnter: (callback: () => void) => {
      afterEnter = callback
    },
    async close() {
      forgetBotCliTurnInput(PTY_ID)
      runtime.stopBotCliHomeLifecycle()
      runtime.botCliAlerts.dispose()
      vi.clearAllTimers()
      vi.useRealTimers()
      vi.restoreAllMocks()
      if (previousOwner === undefined) {
        ptyOwnership.delete(PTY_ID)
      } else {
        ptyOwnership.set(PTY_ID, previousOwner)
      }
      setStructuredAgentSessionHost(null)
      db.close()
      await closeTestAgentSessionRecordStores()
      runtime.botItems.dispose()
      closeBotCliDbWorkers()
      await rm(root, { recursive: true, force: true })
    }
  }
}
