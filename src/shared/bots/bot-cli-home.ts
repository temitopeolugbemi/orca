import type { Bot } from '../bot-types'
import { agentChatPermissionModes } from '../agent-launch/permissions/agent-chat-permission-support'
import {
  agentPermissionHasTerminalChoice,
  type AgentPermissionChoice
} from '../agent-launch/permissions/tui-agent-permission-choice'
import { BOTS_CLI_SESSIONS_RUNTIME_CAPABILITY } from '../bot-runtime-capabilities'

export function botCliHomePermission(
  bot: Pick<Bot, 'agent'> & { permissionMode?: unknown }
): AgentPermissionChoice | null {
  if (bot.agent !== 'claude') {
    return null
  }
  const permission = bot.permissionMode === undefined ? 'ask' : bot.permissionMode
  const support = agentChatPermissionModes(bot.agent)
  const mapped = support?.modes.find((mode) => mode === permission)
  return mapped && agentPermissionHasTerminalChoice(bot.agent, mapped) ? mapped : null
}

export function canStartBotCliSession(bot: Bot, capabilities: readonly string[]): boolean {
  return (
    capabilities.includes(BOTS_CLI_SESSIONS_RUNTIME_CAPABILITY) &&
    !bot.firstRun &&
    bot.shareViewer === undefined &&
    botCliHomePermission(bot) !== null
  )
}
