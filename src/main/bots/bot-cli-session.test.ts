// @orca-isolated-worker -- This suite owns a temporary session database.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { launchBotCliSession } from './bot-cli-session'
import { readBotCliSessionStatus } from './bot-cli-session-status'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import { writeBotToolServers } from './bot-tools-file'
import { canStartBotCliSession } from '../../shared/bots/bot-cli-home'
import { BOT_CLI_METHODS } from '../runtime/rpc/methods/bots-cli'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { runWithActiveRpcCaller } from '../runtime/rpc/callers/active-call'
import { mkdir, readFile, writeFile, access } from 'node:fs/promises'
import { join } from 'node:path'

let fixture: Awaited<ReturnType<typeof botCliSessionFixture>>
beforeEach(async () => {
  fixture = await botCliSessionFixture()
})
afterEach(async () => {
  await fixture?.close()
})

function instructionArgs(sessionId: string): string[] {
  return [
    '--append-system-prompt-file',
    join(fixture.root, 'bot-cli-prompts', `${sessionId}.md`),
    '--add-dir',
    join(fixture.root, 'bot-linked-skills', fixture.bot.id)
  ]
}

it('launches Same as chats with the chat account and explicit default permission', async () => {
  const result = await launchBotCliSession(fixture.context, fixture.bot.id)
  expect(fixture.launches[0]).toMatchObject({
    args: [
      'claude',
      '--permission-mode',
      'default',
      '--setting-sources=user,project,local',
      '--strict-mcp-config',
      '--mcp-config={"mcpServers":{"orca-notes":{"type":"stdio","command":"node","args":["notes.mjs"]}}}',
      ...instructionArgs(result.sessionId)
    ],
    env: {
      CLAUDE_CONFIG_DIR: fixture.accountHome,
      ORCA_BOT_TOOLS_TOKEN: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/)
    },
    cwd: fixture.folder,
    background: true
  })
  expect(result.tools).toEqual({ servers: ['orca-notes'], appBound: false })
})

it('launches Full access with the chat bypass flag', async () => {
  fixture.bot.permissionMode = 'full-access'
  const result = await launchBotCliSession(fixture.context, fixture.bot.id)
  expect(fixture.launches[0]!.args).toEqual([
    'claude',
    '--dangerously-skip-permissions',
    '--setting-sources=user,project,local',
    '--strict-mcp-config',
    '--mcp-config={"mcpServers":{"orca-notes":{"type":"stdio","command":"node","args":["notes.mjs"]}}}',
    ...instructionArgs(result.sessionId)
  ])
})

it('starts the bot screen canary after launch without needing a hook or delivery', async () => {
  vi.useFakeTimers({ fakeNodeBuiltins: true })
  try {
    const notices: unknown[] = []
    fixture.runtime.onNotificationDispatched((event) => {
      if (event.type === 'notification') {
        notices.push(event)
      }
    })
    const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(notices).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({
      paneKey: launched.paneKey,
      notificationId: expect.stringContaining(':unrecognised-screen:')
    })
    expect((await readBotCliSessionStatus(fixture.context, launched.sessionId)).alerts).toEqual([
      'unrecognised-screen'
    ])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(notices).toHaveLength(1)
  } finally {
    fixture.runtime.botCliAlerts.dispose()
    vi.useRealTimers()
  }
})

it('refuses an unmappable permission before creating a session', async () => {
  Object.assign(fixture.bot, { permissionMode: 'future-mode' })
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'permission setting cannot be used'
  )
  expect(fixture.store.listRecords()).toEqual([])
})

it('keeps an empty Orca server set strict', async () => {
  await writeBotToolServers(fixture.folder, [])
  const result = await launchBotCliSession(fixture.context, fixture.bot.id)
  expect(fixture.launches[0]!.args).toEqual([
    'claude',
    '--permission-mode',
    'default',
    '--setting-sources=user,project,local',
    '--strict-mcp-config',
    '--mcp-config={"mcpServers":{}}',
    ...instructionArgs(result.sessionId)
  ])
  expect(result.tools.servers).toEqual([])
})

it('refuses agent callers at launch and status', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  for (const caller of [
    { kind: 'local-cli' },
    { kind: 'paired-device', deviceId: 'phone', agent: true }
  ] as const) {
    const context = { ...fixture.context, caller }
    await expect(launchBotCliSession(context, fixture.bot.id)).rejects.toThrow(
      'Agent callers cannot'
    )
    await expect(readBotCliSessionStatus(context, launched.sessionId)).rejects.toThrow(
      'Agent callers cannot'
    )
  }
  expect(fixture.store.listRecords().map((record) => record.sessionId)).toEqual([
    launched.sessionId
  ])
})

it('lets the owner launch and inspect from a paired device', async () => {
  const context = {
    ...fixture.context,
    caller: { kind: 'paired-device' as const, deviceId: 'owner-phone' }
  }
  const launched = await launchBotCliSession(context, fixture.bot.id)
  await expect(readBotCliSessionStatus(context, launched.sessionId)).resolves.toMatchObject({
    live: true,
    botId: fixture.bot.id
  })
})

it('refuses bot session callers before launch', async () => {
  await expect(
    runWithActiveRpcCaller(
      { kind: 'local-cli' },
      () => launchBotCliSession(fixture.context, fixture.bot.id),
      'session-bot-caller'
    )
  ).rejects.toThrow('Bot sessions cannot')
  expect(fixture.store.listRecords()).toEqual([])
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  await expect(
    runWithActiveRpcCaller(
      { kind: 'local-cli' },
      () => readBotCliSessionStatus(fixture.context, launched.sessionId),
      'session-bot-caller'
    )
  ).rejects.toThrow('Bot sessions cannot')
})

it('refuses teammates including the workspace tier', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  for (const workspaceTier of [undefined, true] as const) {
    const context = {
      ...fixture.context,
      callerScope: {
        kind: 'bot-share' as const,
        botId: fixture.bot.id,
        accountId: 'teammate',
        workspaceTier
      }
    }
    await expect(launchBotCliSession(context, fixture.bot.id)).rejects.toThrow('Teammates cannot')
    await expect(readBotCliSessionStatus(context, launched.sessionId)).rejects.toThrow(
      'Teammates cannot'
    )
  }
  expect(fixture.store.listRecords().map((record) => record.sessionId)).toEqual([
    launched.sessionId
  ])
})

it('refuses a non-Claude bot', async () => {
  fixture.bot.agent = 'codex'
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'support Claude only'
  )
  expect(fixture.store.listRecords()).toEqual([])
})

it('keeps first-run and shared bots on chat and requires the host capability', async () => {
  expect(canStartBotCliSession(fixture.bot, [])).toBe(false)
  expect(canStartBotCliSession(fixture.bot, ['bots.cli-sessions.v1'])).toBe(true)
  fixture.bot.firstRun = true
  expect(canStartBotCliSession(fixture.bot, ['bots.cli-sessions.v1'])).toBe(false)
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'Finish this bot’s setup'
  )
  delete fixture.bot.firstRun
  Object.assign(fixture.bot, { shareViewer: {} })
  expect(canStartBotCliSession(fixture.bot, ['bots.cli-sessions.v1'])).toBe(false)
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'Finish this bot’s setup'
  )
})

it('serves owner launch and status through the RPC methods', async () => {
  const dispatcher = new RpcDispatcher({ runtime: fixture.runtime, methods: BOT_CLI_METHODS })
  const launched = await dispatcher.dispatch(
    { id: 'launch', authToken: '', method: 'bots.cli.launch', params: { botId: fixture.bot.id } },
    { caller: { kind: 'desktop' }, callerScope: { kind: 'owner' } }
  )
  expect(launched).toMatchObject({
    ok: true,
    result: { kind: 'cli', botId: fixture.bot.id, tools: { servers: ['orca-notes'] } }
  })
  const record = fixture.store.listRecords()[0]!
  const status = await dispatcher.dispatch(
    {
      id: 'status',
      authToken: '',
      method: 'bots.cli.status',
      params: { sessionId: record.sessionId }
    },
    { caller: { kind: 'desktop' }, callerScope: { kind: 'owner' } }
  )
  expect(status).toMatchObject({ ok: true, result: { kind: 'cli', live: true } })
})

it('records a refused terminal launch as ended', async () => {
  vi.spyOn(fixture.runtime, 'createTerminal').mockRejectedValue(new Error('No terminal available'))
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'No terminal available'
  )
  const [record] = fixture.store.listRecords()
  expect(record!.cli!.endedAt).toEqual(expect.any(Number))
  expect(record!.lease.claimStatus).toBe('released')
  await expect(
    access(join(fixture.root, 'bot-cli-prompts', `${record!.sessionId}.md`))
  ).rejects.toThrow()
})

it('trusts the bot folder in the selected account before spawn when automatic trust is on', async () => {
  fixture.settings.agentWorkspaceTrustEnabled = true
  const otherAccount = join(fixture.root, 'other-account')
  await mkdir(otherAccount)
  const otherConfig = join(otherAccount, '.claude.json')
  const original = '{"projects":{}}\n'
  await writeFile(otherConfig, original)
  await launchBotCliSession(fixture.context, fixture.bot.id)
  const key = fixture.folder.replaceAll('\\', '/')
  expect(JSON.parse(fixture.launches[0]!.configAtSpawn)).toEqual({
    projects: { [key]: { hasTrustDialogAccepted: true } }
  })
  expect(await readFile(otherConfig, 'utf8')).toBe(original)
})

it('does not write account trust when automatic trust is off', async () => {
  fixture.settings.agentWorkspaceTrustEnabled = false
  await launchBotCliSession(fixture.context, fixture.bot.id)
  expect(fixture.launches[0]!.configAtSpawn).toBe('{"projects":{}}\n')
  expect(await readFile(fixture.accountConfig, 'utf8')).toBe('{"projects":{}}\n')
})
