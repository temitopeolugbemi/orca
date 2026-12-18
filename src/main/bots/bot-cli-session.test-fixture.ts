import { mkdtemp, mkdir, rm, readFile, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcContext } from '../runtime/rpc/core'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  openTestAgentSessionRecordStore,
  closeTestAgentSessionDatabase,
  closeTestAgentSessionRecordStores
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { makeTestBot } from './bot.test-fixture'
import * as home from './bot-home'
import * as host from './bot-structured-host'
import * as delivery from '../mcp-servers/terminal/terminal-mcp-delivery'
import { writeBotToolServers } from './bot-tools-file'
import { assemblePtySpawnLaunchOptions } from '../ipc/pty/spawn/spawn-options-assembly'
import { assemblePtySpawnEnvDeletions } from '../ipc/pty/spawn/spawn-env-deletions'
import { tokenizeStartupCommand } from '../../shared/agent-launch/startup/tui-agent-startup-shell'
import { prepareClaudeLaunchAccount } from '../claude/structured/launch/claude-launch-account'
import type { ClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-router'
import { resolveAgentStartupPlanInputs } from '../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { resolveAgentLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command'
import * as profilePaths from '../orca-profiles/profile-storage-paths'
import * as processIdentity from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { botCliHomeProfile } from './bot-cli-home-profile.test-fixture'
import * as cliDb from './bot-cli-db.test-fixture'
import type { Repo } from '../../shared/repository/repo-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { botCliSessionDaemonFixture } from './bot-cli-session-daemon.test-fixture'
import { createRestartReconciler } from '../native-chat/agent-session-wire/recovery/structured-agent-session-restart-reconcile'
import { revealCreatedTerminal } from '../runtime/terminal/launch/terminal-create-reveal'
import { resolveTerminalPresentation } from '../runtime/terminal/launch/terminal-presentation'
import type { RuntimeNotifier } from '../runtime/client/events/runtime-notifier-contract'

export async function botCliSessionFixture(
  options: { reveal?: RuntimeNotifier['revealTerminalSession']; homeStore?: boolean } = {}
) {
  vi.stubEnv('NO_PROXY', undefined)
  vi.stubEnv('no_proxy', undefined)
  vi.stubEnv('CLAUDE_CODE_CUSTOM_OAUTH_URL', undefined)
  if (process.getuid) {
    vi.spyOn(process, 'getuid').mockReturnValue(1000)
  }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'bot-cli-session space-')))
  vi.spyOn(profilePaths, 'getProfileUserDataPath').mockReturnValue(root)
  const folder = join(root, 'bot')
  await mkdir(folder)
  await writeBotToolServers(folder, [{ name: 'orca-notes', command: 'node', args: ['notes.mjs'] }])
  let store = await openTestAgentSessionRecordStore(root)
  const settings = {
    agentWorkspaceTrustEnabled: false,
    terminalInlineImages: false,
    terminalWindowsShell: 'powershell'
  } as GlobalSettings
  const repos: Repo[] = []
  const bot = makeTestBot({ agent: 'claude', permissionMode: undefined })
  const profile = botCliHomeProfile(bot, settings, repos)
  cliDb.prepareBotCliDbWorker(root)
  let runtime = new OrcaRuntimeService(options.homeStore ? profile : undefined)
  cliDb.installBotCliDbWorker(runtime, root)
  vi.spyOn(runtime, 'requireStore').mockReturnValue(profile)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(processIdentity, 'readProcessStartTimeMs').mockResolvedValue(1796590000000)
  const accountHome = join(root, 'selected-account')
  await mkdir(accountHome)
  const accountConfig = join(accountHome, '.claude.json')
  await writeFile(accountConfig, '{"projects":{}}\n')
  vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime.bots, 'list').mockReturnValue([bot])
  vi.spyOn(runtime.bots, 'assertEnabled').mockImplementation(() => {})
  vi.spyOn(home, 'botHomeFolder').mockReturnValue(folder)
  vi.spyOn(delivery, 'claudeRefusesMcpConfig').mockResolvedValue(false)
  const daemon = botCliSessionDaemonFixture(bot)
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
    configAtSpawn: string
    leaseAtSpawn: string | undefined
  }[] = []
  const reveal = options.reveal
  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_worktree, options = {}) => {
    const plan = resolveAgentStartupPlanInputs({
      agent: options.startupAgent ?? 'codex',
      settings: {
        agentPermissionDefault: 'full-access',
        agentDefaultArgs: {
          claude: '--mcp-config=agent-defaults.json --dangerously-skip-permissions'
        }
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
    const scrubbed = assemblePtySpawnEnvDeletions({
      env: {
        ...env,
        ORCA_AGENT_SESSION_ID: 'parent-session',
        ORCA_BOT_TOOLS_TOKEN: 'parent-token'
      },
      callerEnvToDelete: ['UNRELATED_SECRET'],
      agentTeamsEnvToDelete: [],
      isDaemonHostSpawn: true,
      connectionId: null,
      skipCodexHomeEnv: false,
      stripInheritedOrcaCodexHome: false,
      codexResumeHomeSelected: false,
      settings
    })
    const prepared = await assemblePtySpawnLaunchOptions({
      args: { cols: 80, rows: 24, launchAgent: options.startupAgent, worktreeId: 'folder:w1' },
      ...scrubbed,
      cwd: options.cwd,
      isDaemonHostSpawn: true,
      preAdoptedStablePane: false,
      isNewSession: true,
      launchCommand: command.command,
      codexRuntime: 'host',
      expectedWslDistro: null,
      requestedAgentTeamsPath: undefined,
      selectedCodexHomePath: null,
      shellOverride: undefined,
      paneKey: `${options.tabId}:${options.leafId}`,
      sessionId: options.sessionId,
      spawnIntent: undefined,
      // The bot's home folder workspace, as the runtime store resolves it in production.
      store: {
        getFolderWorkspace: (id: string) => (id === 'w1' ? { folderPath: folder } : undefined)
      },
      claudeAuth: null,
      getSettings: () => settings
    })
    const parsed = tokenizeStartupCommand(
      prepared.launchCommand!,
      process.platform === 'win32' ? 'powershell' : 'posix'
    )
    if (!parsed.ok) {
      throw new Error('Fixture command could not be parsed')
    }
    launches.push({
      args: parsed.tokens,
      env: prepared.env!,
      envToDelete: scrubbed.envToDelete,
      cwd: options.cwd,
      background:
        options.presentation === undefined &&
        options.surfaceOwner === false &&
        options.activate === false &&
        options.focus === false,
      configAtSpawn: await readFile(accountConfig, 'utf8'),
      leaseAtSpawn: store.getRecord(prepared.env!.ORCA_AGENT_SESSION_ID!)?.lease.claimStatus
    })
    options.onPtySpawnDispatched?.()
    await daemon.spawn(options.sessionId!, prepared.spawnOptions.ptyToolGrant!, prepared.env)
    runtime.registerPty(options.sessionId!, 'folder:w1', null, {
      tabId: options.tabId!,
      leafId: options.leafId!,
      terminalHandle: options.preAllocatedHandle
    })
    runtime.markPtyLivenessLive(options.sessionId!)
    await revealCreatedTerminal({
      notifier: reveal ? { revealTerminalSession: reveal } : null,
      workspace: { id: 'folder:w1', path: folder },
      ptyId: options.sessionId!,
      handle: options.preAllocatedHandle!,
      cwd: options.cwd!,
      launchOpts: options,
      effectiveLaunchConfig: undefined,
      launchToken: undefined,
      adoptedStablePane: false,
      presentation: resolveTerminalPresentation(options),
      opts: options,
      tabId: options.tabId!,
      leafId: options.leafId!
    })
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
      preview: '',
      processId: 43121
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
    accountConfig,
    settings,
    repos,
    bot,
    get store() {
      return store
    },
    keeper: daemon.keeper,
    front: daemon.front,
    client: daemon.client,
    get grants() {
      return daemon.grants
    },
    exitPty: daemon.exitPty,
    async restart(options: { runtime?: boolean } = {}) {
      setStructuredAgentSessionHost(null)
      if (options.runtime) {
        runtime.stopBotCliHomeLifecycle()
        runtime.botCliAlerts.dispose()
        cliDb.prepareBotCliDbWorker(root)
        runtime = new OrcaRuntimeService(profile)
        cliDb.installBotCliDbWorker(runtime, root)
        vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
      }
      daemon.restart()
      await closeTestAgentSessionDatabase(root)
      store = await openTestAgentSessionRecordStore(root)
      installed.deps.store = store
      setStructuredAgentSessionHost(installed)
      return createRestartReconciler({
        store,
        probe: async () => ({ outcome: 'indeterminate', reason: 'No native transport' }),
        now: Date.now
      })
    },
    get runtime() {
      return runtime
    },
    get context() {
      return { ...context, runtime }
    },
    launches,
    async close() {
      runtime.stopBotCliHomeLifecycle()
      runtime.botCliAlerts.dispose()
      daemon.close()
      setStructuredAgentSessionHost(null)
      vi.restoreAllMocks()
      vi.unstubAllEnvs()
      await closeTestAgentSessionRecordStores()
      runtime.botItems.dispose()
      cliDb.closeBotCliDbWorkers()
      await rm(root, { recursive: true, force: true })
    }
  }
}
