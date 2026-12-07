import type { AgentPermissionChoice } from '../../shared/agent-launch/permissions/tui-agent-permission-choice'
import {
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { claudeStructuredPermissionOptions } from '../claude/structured/launch/claude-structured-permission-options'
import { CLAUDE_DEFAULT_SETTING_SOURCES } from '../claude/structured/launch/claude-discovery-options'
import { claudeServerConfig } from './bot-tools-claude'
import {
  withLoopbackNoProxy,
  withSessionMcpToolsEnv,
  type SessionMcpTools
} from '../mcp-servers/session-mcp-tools'
import { BOT_CLI_ALLOWED_TOOL, BOT_CLI_MCP_SERVER } from '../../shared/bots/bot-cli-mailbox-tool'
import {
  claudeRefusesMcpConfig,
  withArgs,
  platformOf,
  type TerminalMcpLaunch
} from '../mcp-servers/terminal/terminal-mcp-delivery'

export async function botCliSessionCommand(
  launch: TerminalMcpLaunch & { env: Record<string, string>; envToDelete: string[] },
  permission: AgentPermissionChoice,
  tools: SessionMcpTools,
  session: {
    sessionId: string
    spawnToken: string
    promptFile: string
    mailboxUrl: string
    additionalDirectories: readonly string[]
  }
): Promise<{ command: string; additionalDirectories: readonly string[] }> {
  if (await claudeRefusesMcpConfig(launch, 'claude')) {
    throw new Error(
      'Claude Code’s organization settings do not allow this session’s MCP configuration.'
    )
  }
  const permissions = claudeStructuredPermissionOptions(permission)
  const mcpServers = Object.fromEntries(
    tools.servers.map((server) => [server.name, claudeServerConfig(server, platformOf(launch))])
  )
  if (Object.hasOwn(mcpServers, BOT_CLI_MCP_SERVER)) {
    throw new Error('The MCP server name orca is reserved for this bot CLI session.')
  }
  mcpServers[BOT_CLI_MCP_SERVER] = {
    type: 'http',
    url: session.mailboxUrl,
    headers: { authorization: 'Bearer ${ORCA_BOT_TOOLS_TOKEN}' }
  }
  const args = [
    ...(permissions.permissionMode ? ['--permission-mode', permissions.permissionMode] : []),
    ...Object.keys(permissions.extraArgs ?? {}).map((flag) => `--${flag}`),
    `--setting-sources=${CLAUDE_DEFAULT_SETTING_SOURCES.join(',')}`,
    '--strict-mcp-config',
    '--allowed-tools',
    BOT_CLI_ALLOWED_TOOL,
    `--mcp-config=${JSON.stringify({ mcpServers })}`,
    '--append-system-prompt-file',
    session.promptFile,
    ...session.additionalDirectories.flatMap((directory) => ['--add-dir', directory])
  ]
  const command = withArgs({ ...launch, command: 'claude' }, ['claude'], args)
  if (!command) {
    throw new Error('Could not build the bot’s Claude CLI command.')
  }
  const inheritedProxy = Object.fromEntries(
    ['NO_PROXY', 'no_proxy'].flatMap((key) => {
      const value =
        launch.env[key] ?? (launch.envToDelete.includes(key) ? undefined : process.env[key])
      return value === undefined ? [] : [[key, value]]
    })
  )
  const env = {
    ...withLoopbackNoProxy(withSessionMcpToolsEnv(inheritedProxy, tools)),
    [ORCA_AGENT_SESSION_ID_ENV]: session.sessionId,
    [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: session.spawnToken
  }
  Object.assign(launch.env, env)
  for (let index = launch.envToDelete.length - 1; index >= 0; index--) {
    if (Object.hasOwn(env, launch.envToDelete[index]!)) {
      launch.envToDelete.splice(index, 1)
    }
  }
  return { command, additionalDirectories: session.additionalDirectories }
}
