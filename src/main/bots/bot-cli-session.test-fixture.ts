import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  openTestAgentSessionRecordStore,
  closeTestAgentSessionRecordStores
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { makeTestBot } from './bot.test-fixture'
import * as home from './bot-home'
import * as host from './bot-structured-host'
import * as delivery from '../mcp-servers/terminal/terminal-mcp-delivery'
import { botToolRelay } from './tool-relay/bot-tool-relay'
import { writeBotToolServers } from './bot-tools-file'
import { withSpawnTerminalMcpServers } from '../mcp-servers/terminal/terminal-mcp-spawn-step'
import { tokenizeStartupCommand } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { prepareClaudeLaunchAccount } from '../claude/structured/launch/claude-launch-account'
import type { ClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-router'
import { resolveAgentStartupPlanInputs } from '../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { resolveAgentLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command'

export async function botCliSessionFixture() {
  vi.stubEnv('NO_PROXY', undefined)
  vi.stubEnv('no_proxy', undefined)
  const root = await mkdtemp(join(tmpdir(), 'bot-cli-session-'))
  const folder = join(root, 'bot')
  await mkdir(folder)
  await writeBotToolServers(folder, [{ name: 'orca-notes', command: 'node', args: ['notes.mjs'] }])
  const store = await openTestAgentSessionRecordStore(root)
  const runtime = new OrcaRuntimeService()
  const bot = makeTestBot({ agent: 'claude', permissionMode: undefined })
  const accountHome = join(root, 'selected-account')
  vi.spyOn(runtime.bots, 'list').mockReturnValue([bot])
  vi.spyOn(runtime.bots, 'assertEnabled').mockImplementation(() => {})
  vi.spyOn(home, 'botHomeFolder').mockReturnValue(folder)
  vi.spyOn(delivery, 'claudeRefusesMcpConfig').mockResolvedValue(false)
  vi.spyOn(botToolRelay, 'grant').mockResolvedValue({
    origin: 'http://127.0.0.1:4100',
    token: 'fixture-token'
  })
  // The fixture host supplies a real SQL store without starting an app or provider.
  const installed = {
    deps: { store, claimKeyId: 'cli-test' }
  } as unknown as StructuredAgentSessionHost
  setStructuredAgentSessionHost(installed)
  vi.spyOn(host, 'requireStructuredHost').mockResolvedValue(installed)
  vi.spyOn(host, 'requireStructuredHostUnlessShuttingDown').mockResolvedValue(installed)
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      runtimeKind: 'native',
      agent: 'claude',
      provider: 'claude',
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: 'folder:w1',
        workspaceKind: 'folder'
      },
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome },
      hostLaunchDirectory: folder,
      launchEnv: {},
      launchArgs: []
    })
  )
  const launches: {
    args: string[]
    env: Record<string, string>
    envToDelete: string[]
    cwd: string | undefined
    background: boolean
    skipWorkspaceTrust: boolean
  }[] = []
  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_worktree, options = {}) => {
    const plan = resolveAgentStartupPlanInputs({
      agent: options.startupAgent ?? 'codex',
      settings: {
        agentPermissionDefault: 'full-access',
        agentDefaultArgs: { claude: '--mcp-config=personal.json --dangerously-skip-permissions' }
      },
      agentArgs: options.agentArgs,
      sessionOptions: options.sessionOptions,
      platform: 'linux',
      isRemote: false,
      shell: 'posix'
    })
    const command = resolveAgentLaunchCommand({ ...plan, shell: 'posix' })
    if (!command.ok) {
      throw new Error('Fixture launch plan was refused')
    }
    const env: Record<string, string> = {}
    if (options.startupAgent === 'claude') {
      // Both chat and terminal auth use the selected profile router at launch.
      const router = {
        prepareLaunch: async () => ({
          configDir: accountHome,
          provenance: 'profile:chosen',
          envPatch: { CLAUDE_CONFIG_DIR: accountHome }
        })
      } as unknown as ClaudeProfileRouter
      await prepareClaudeLaunchAccount(router, env, accountHome)
    }
    const envToDelete = ['ORCA_BOT_TOOLS_TOKEN']
    const prepared = await withSpawnTerminalMcpServers(
      {
        paneKey: `${options.tabId}:${options.leafId}`,
        args: {},
        envToDelete,
        cwd: options.cwd,
        preAdoptedStablePane: false,
        launchCommand: command.command,
        codexRuntime: 'host',
        expectedWslDistro: null,
        selectedCodexHomePath: null
      },
      {
        launchAgent: options.startupAgent,
        command: command.command,
        env,
        shell: 'posix',
        connectionId: undefined
      }
    )
    const parsed = tokenizeStartupCommand(prepared.command!, 'posix')
    if (!parsed.ok) {
      throw new Error('Fixture command could not be parsed')
    }
    launches.push({
      args: parsed.tokens,
      env,
      envToDelete,
      cwd: options.cwd,
      background:
        options.presentation === 'background' &&
        options.activate === false &&
        options.focus === false,
      skipWorkspaceTrust: prepared.skipWorkspaceTrust === true
    })
    options.onPtySpawnDispatched?.()
    runtime.registerPty(options.sessionId!, 'folder:w1', null, {
      tabId: options.tabId!,
      leafId: options.leafId!,
      terminalHandle: options.preAllocatedHandle
    })
    runtime.markPtyLivenessLive(options.sessionId!)
    // This boundary substitutes a PTY process; launch arguments and persisted rows are real.
    return {
      ptyId: options.sessionId!,
      handle: options.preAllocatedHandle!,
      worktreeId: 'folder:w1',
      worktreePath: folder,
      branch: '',
      tabId: options.tabId!,
      leafId: options.leafId!,
      title: null,
      connected: true,
      writable: true,
      lastOutputAt: null,
      preview: ''
    }
  })
  const context: RpcContext = {
    runtime,
    caller: { kind: 'desktop' },
    callerScope: { kind: 'owner' }
  }
  return {
    root,
    folder,
    accountHome,
    bot,
    store,
    runtime,
    context,
    launches,
    async close() {
      setStructuredAgentSessionHost(null)
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      await closeTestAgentSessionRecordStores()
      await rm(root, { recursive: true, force: true })
    }
  }
}
