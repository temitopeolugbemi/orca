import '../../pty-subprocess/testing/mock-descendant-sweep'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonServer } from '../daemon-server'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import type { ToolRelayFrontServeResult } from '../../protocol/daemon-tool-relay-front-protocol'
import * as processIdentity from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { DaemonPtyAdapter } from '../../providers/adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../../providers/routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../../providers/routing/degraded-daemon-pty-provider'

let directory: string
let server: DaemonServer
let client: DaemonClient
let exit: () => void
let prepare: () => Promise<void>
let reconnect: () => Promise<void>
let adapters: DaemonPtyAdapter[]

beforeEach(async () => {
  adapters = []
  directory = mkdtempSync(join(tmpdir(), 'pty-grants-'))
  const socketPath = getDaemonSocketPath(directory)
  const tokenPath = join(directory, 'daemon.token')
  vi.spyOn(processIdentity, 'readProcessStartTimeMs').mockResolvedValue(1796590000000)
  prepare = async () => {}
  server = new DaemonServer({
    socketPath,
    tokenPath,
    launchNonce: 'grant-daemon',
    hostTerminalLedgerDir: join(directory, 'terminals'),
    preparePtySpawn: () => prepare(),
    spawnSubprocess: (): SubprocessHandle => ({
      pid: 43121,
      getForegroundProcess: () => null,
      write() {},
      resize() {},
      signal() {},
      onData() {},
      dispose() {},
      kill: () => exit(),
      forceKill: () => exit(),
      terminateOwnedTree: () => 'unavailable',
      onExit: (callback) => {
        exit = () => callback(0)
      }
    })
  })
  await server.start()
  reconnect = async () => {
    client?.disconnect()
    client = new DaemonClient({ socketPath, tokenPath })
    await client.ensureConnected()
  }
  await reconnect()
})
afterEach(async () => {
  for (const adapter of adapters) {
    adapter.dispose()
  }
  client?.disconnect()
  await server?.shutdown()
  vi.restoreAllMocks()
  rmSync(directory, { recursive: true, force: true })
})

const payload = () => ({
  sessionId: 'pty-one',
  cols: 80,
  rows: 24,
  env: {
    ORCA_PANE_KEY: 'tab-bot:leaf-bot',
    ORCA_AGENT_SESSION_ID: 'session-one',
    ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn-one',
    ORCA_BOT_TOOLS_TOKEN: 'token-one'
  },
  ptyToolGrant: {
    daemonInstance: 'grant-daemon',
    sessionId: 'session-one',
    spawnToken: 'spawn-one',
    kept: { grants: [{ owner: 'bot-one', token: 'token-one', folders: { bot: directory } }] }
  }
})
const identity = { ptyId: 'pty-one', sessionId: 'session-one', spawnToken: 'spawn-one' }

function mainAdapter() {
  const adapter = new DaemonPtyAdapter({
    socketPath: getDaemonSocketPath(directory),
    tokenPath: join(directory, 'daemon.token')
  })
  adapters.push(adapter)
  return adapter
}

it('publishes bot markers on fresh spawn and restart reattachment before session recovery', async () => {
  const first = mainAdapter()
  await first.spawn({ ...payload(), cwd: directory, isNewSession: true })
  expect([...first.getBotCliPtyMarkers()]).toEqual([['pty-one', { paneKey: 'tab-bot:leaf-bot' }]])
  first.dispose()
  const restored = mainAdapter()
  expect([...restored.getBotCliPtyMarkers()]).toEqual([])
  await restored.attach('pty-one')
  expect([...restored.getBotCliPtyMarkers()]).toEqual([
    ['pty-one', { paneKey: 'tab-bot:leaf-bot' }]
  ])
  const router = new DaemonPtyRouter({ current: restored, legacy: [] })
  const degraded = new DegradedDaemonPtyProvider({
    current: restored,
    legacy: [],
    fallback: mainAdapter()
  })
  expect([...router.getBotCliPtyMarkers()]).toEqual([['pty-one', { paneKey: 'tab-bot:leaf-bot' }]])
  expect([...degraded.getBotCliPtyMarkers()]).toEqual([
    ['pty-one', { paneKey: 'tab-bot:leaf-bot' }]
  ])
  exit()
  await expect.poll(() => [...restored.getBotCliPtyMarkers()]).toEqual([])
})

it('publishes bot markers in daemon inventory before main attaches the PTY', async () => {
  await client.request('createOrAttach', payload())
  const restored = mainAdapter()
  expect([...restored.getBotCliPtyMarkers()]).toEqual([])
  await restored.listProcesses()
  expect([...restored.getBotCliPtyMarkers()]).toEqual([
    ['pty-one', { paneKey: 'tab-bot:leaf-bot' }]
  ])
})

it('recovers bot markers during startup adoption before session recovery', async () => {
  await client.request('createOrAttach', { ...payload(), sessionId: 'folder:fixture@@serve-bot' })
  const restored = mainAdapter()
  expect(await restored.reconcileOnStartup(new Set(['folder:fixture']))).toEqual({
    alive: ['folder:fixture@@serve-bot'],
    killed: []
  })
  expect([...restored.getBotCliPtyMarkers()]).toEqual([
    ['folder:fixture@@serve-bot', { paneKey: 'tab-bot:leaf-bot' }]
  ])
})

it('keeps legacy fresh grant evidence but leaves a legacy reattach unmarked', async () => {
  const request = DaemonClient.prototype.request
  vi.spyOn(DaemonClient.prototype, 'request').mockImplementation(async function (
    this: DaemonClient,
    ...args
  ) {
    const result = await request.apply(this, args)
    if (args[0] === 'createOrAttach' && result && typeof result === 'object') {
      const legacy = { ...result } as Record<string, unknown>
      delete legacy.botCli
      return legacy
    }
    if (
      args[0] === 'listSessions' &&
      result &&
      typeof result === 'object' &&
      'sessions' in result
    ) {
      return {
        ...result,
        sessions: (result.sessions as Record<string, unknown>[]).map((session) => {
          const legacy = { ...session }
          delete legacy.botCli
          return legacy
        })
      }
    }
    return result
  })
  const first = mainAdapter()
  await first.spawn({ ...payload(), cwd: directory, isNewSession: true })
  expect([...first.getBotCliPtyMarkers()]).toEqual([['pty-one', { paneKey: 'tab-bot:leaf-bot' }]])
  await first.listProcesses()
  expect([...first.getBotCliPtyMarkers()]).toEqual([['pty-one', { paneKey: 'tab-bot:leaf-bot' }]])
  const identity = DaemonClient.prototype.getDaemonIdentity
  vi.spyOn(DaemonClient.prototype, 'getDaemonIdentity').mockImplementation(function (
    this: DaemonClient
  ) {
    const current = identity.call(this)
    return current ? { ...current, launchNonce: 'replacement-daemon' } : null
  })
  await first.listProcesses()
  expect([...first.getBotCliPtyMarkers()]).toEqual([])
  first.dispose()
  const restored = mainAdapter()
  await restored.attach('pty-one')
  expect([...restored.getBotCliPtyMarkers()]).toEqual([])
})

it('keeps a PTY grant across authenticated clients and removes it on physical exit', async () => {
  expect(client.getDaemonIdentity()?.ptyToolGrants).toBe(true)
  await expect(client.request('createOrAttach', payload())).resolves.toMatchObject({
    ptyToolGrantReceipt: 'pty:pty-one:spawn-one'
  })
  await reconnect()
  const served = await client.request<ToolRelayFrontServeResult>('toolRelayFrontServe', undefined)
  expect(served.kept).toEqual([
    {
      relayId: 'pty:pty-one:spawn-one',
      chatKey: 'session-one',
      grants: [{ owner: 'bot-one', token: 'token-one', folders: { bot: directory } }]
    }
  ])
  await expect(client.request('ptyToolGrantStatus', identity)).resolves.toMatchObject({
    state: 'running',
    pid: 43121,
    processStartTimeMs: 1796590000000
  })
  exit()
  await expect
    .poll(
      async () =>
        (await client.request<ToolRelayFrontServeResult>('toolRelayFrontServe', undefined)).kept
    )
    .toEqual([])
  await expect(client.request('ptyToolGrantStatus', identity)).resolves.toEqual({ state: 'gone' })
})

it('refuses a tool grant pinned to another daemon before creating a PTY', async () => {
  const request = payload()
  request.ptyToolGrant.daemonInstance = 'another-daemon'
  await expect(client.request('createOrAttach', request)).rejects.toThrow('does not match')
  expect(server.host.listSessions()).toEqual([])
  const served = await client.request<ToolRelayFrontServeResult>('toolRelayFrontServe', undefined)
  expect(served.kept).toEqual([])
})

it('keeps a pending PTY grant visible before asynchronous spawn preparation', async () => {
  const gate = Promise.withResolvers<void>()
  prepare = () => gate.promise
  const spawning = client.request('createOrAttach', payload())
  try {
    await expect
      .poll(() => client.request('ptyToolGrantStatus', identity))
      .toEqual({ state: 'launching' })
    const served = await client.request<ToolRelayFrontServeResult>('toolRelayFrontServe', undefined)
    expect(served.kept).toHaveLength(1)
    expect(server.host.listSessions()).toEqual([])
  } finally {
    gate.resolve()
  }
  await spawning
})
