// When opening a bot shows its agent's terminal instead of its Home Chat, and with what permission.
import {
  agentChatPermissionModes,
  chatAsksNoApprovals,
  savedChatPermissionMode
} from '../agent-launch/permissions/agent-chat-permission-support'
import {
  agentPermissionHasTerminalChoice,
  type AgentPermissionChoice
} from '../agent-launch/permissions/tui-agent-permission-choice'
import { botHomeMode, type Bot } from './bot-record-schemas'

/** Never wider than the bot's chats; null when none is known to fit, so it opens on its chat. */
export function botCliHomePermission(
  bot: Pick<Bot, 'agent' | 'permissionMode'>
): AgentPermissionChoice | null {
  if (chatAsksNoApprovals(bot.agent)) {
    return 'own'
  }
  const support = agentChatPermissionModes(bot.agent)
  // Without its own, the bot's chats follow the owner's setting on its host, unknown here.
  const chats =
    support && bot.permissionMode ? savedChatPermissionMode(support, bot.permissionMode) : null
  if (chats && agentPermissionHasTerminalChoice(bot.agent, chats)) {
    return chats
  }
  if (agentPermissionHasTerminalChoice(bot.agent, 'ask')) {
    return 'ask'
  }
  return chats === 'full-access' ? 'own' : null
}

/** Whether opening this bot shows its agent's terminal instead of its Home Chat. */
export function opensBotCliHome(bot: Bot): boolean {
  return (
    botHomeMode(bot) === 'cli' &&
    !bot.firstRun &&
    bot.shareViewer === undefined &&
    botCliHomePermission(bot) !== null
  )
}
