import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { canStartBotCliSession } from '../../../../shared/bots/bot-cli-home'
import { BOT_RUNTIME_CAPABILITIES } from '../../../../shared/bot-runtime-capabilities'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { isLocalBotOwner } from './desktop-bot-home'

export function canMakeBotSessionHome(bot: Bot, chat: BotChatTreeChat): boolean {
  return (
    isLocalBotOwner(bot) &&
    !bot.firstRun &&
    !chat.closed &&
    !chat.run &&
    chat.origin !== 'home' &&
    (chat.kind !== 'cli' || chat.sessionLive === true)
  )
}

export function canLaunchBotCliSession(bot: Bot, workspaceId?: string): boolean {
  return (
    isLocalBotOwner(bot) &&
    (!workspaceId || workspaceId === folderWorkspaceKey(bot.folderWorkspaceId)) &&
    canStartBotCliSession(bot, BOT_RUNTIME_CAPABILITIES)
  )
}
