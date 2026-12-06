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

let directory: string
let server: DaemonServer
let client: DaemonClient
let exit: () => void
let prepare: () => Promise<void>
let reconnect: () => Promise<void>

beforeEach(async () => {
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
