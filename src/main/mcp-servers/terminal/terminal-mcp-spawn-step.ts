// The spawn assembly's MCP step, for both spawn lanes (window and runtime).
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { takeBotCliSessionSpawn } from '../../bots/bot-cli-session-spawn'
import { launchProviderRelayFrontPin } from '../../provider-relay/provider-relay-front-pins'
import type { PtyToolGrant } from '../../daemon/protocol/daemon-pty-tool-grant'
import type { AgentStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../shared/agent-launch/startup/setup-agent-sequencing'
import { withTerminalMcpServers, type TerminalMcpPaneLaunch } from './terminal-mcp-launch'

/**
 * The spawn assembly's step: the pane's command with the host list's servers, or the command as it
 * was. A launch after a setup script runs the agent's command from its variable, so that is where
 * the servers go then.
 */
export async function withSpawnTerminalMcpServers(
  spawn: {
    paneKey?: string | null
    args: { worktreeId?: string }
    envToDelete: string[]
    cwd: string | undefined
    preAdoptedStablePane: boolean
    launchCommand: string | undefined
    codexRuntime: 'host' | 'wsl' | undefined
    expectedWslDistro: string | null
    selectedCodexHomePath: string | null
  },
  launch: {
    launchAgent: TuiAgent | undefined
    command: string | undefined
    env: Record<string, string>
    shell: AgentStartupShell
    connectionId: string | undefined
  }
): Promise<{
  command: string | undefined
  pane: TerminalMcpPaneLaunch | null
  ptyToolGrant?: PtyToolGrant
  botCliAdditionalDirectories?: readonly string[]
}> {
  const botCli = takeBotCliSessionSpawn(spawn.paneKey)
  if (botCli) {
    if (spawn.preAdoptedStablePane || launch.connectionId || spawn.codexRuntime === 'wsl') {
      throw new Error('Bot CLI sessions require a new terminal on the bot’s native host.')
    }
    const { command, additionalDirectories } = await botCli({
      ...launch,
      command: 'claude',
      cwd: spawn.cwd,
      envToDelete: spawn.envToDelete,
      servers: [],
      token: null
    })
    const sessionId = launch.env.ORCA_AGENT_SESSION_ID!
    const pin = launchProviderRelayFrontPin({ chatKey: sessionId }, launch.env)
    if (!pin) {
      throw new Error('The bot CLI launch has no daemon tool grant.')
    }
    return {
      command,
      botCliAdditionalDirectories: additionalDirectories,
      pane: null,
      ptyToolGrant: {
        ...pin,
        sessionId,
        spawnToken: launch.env.ORCA_AGENT_SESSION_SPAWN_TOKEN!
      }
    }
  }
  const sequenced = launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  const result = await withTerminalMcpServers({
    launchAgent: launch.launchAgent,
    command: sequenced ?? launch.command,
    env: launch.env,
    envToDelete: spawn.envToDelete,
    shell: launch.shell,
    cwd: spawn.cwd,
    worktreeId: spawn.args.worktreeId,
    connectionId: launch.connectionId,
    isFreshLaunch: !spawn.preAdoptedStablePane && spawn.launchCommand !== undefined,
    ...(spawn.codexRuntime === 'wsl' ? { wsl: { distro: spawn.expectedWslDistro } } : {}),
    codexHome: spawn.selectedCodexHomePath
  })
  if (sequenced === undefined) {
    return result
  }
  if (result.command !== undefined && result.command !== sequenced) {
    launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = result.command
  }
  return { command: launch.command, pane: result.pane }
}
