import { useCallback } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeRead } from '../../../../shared/bots/bot-chat-tree'
import { desktopBotHome, isLocalBotOwner } from './desktop-bot-home'
import { chatTreeRead } from './bot-chat-tree-read'
import { useBotHostRead } from './use-bot-host-read'

export function useBotCliHomePaneKey(bot: Bot | null): string | null | undefined {
  const home = bot ? desktopBotHome(bot) : null
  const sessionId = home?.kind === 'cli' ? home.sessionId : null
  const select = useCallback(
    (tree: BotChatTreeRead) =>
      tree.chats.find(
        (chat) => chat.kind === 'cli' && chat.chatId === sessionId && chat.sessionLive === true
      )?.paneKey ?? null,
    [sessionId]
  )
  const owner = bot && isLocalBotOwner(bot) && sessionId ? bot : null
  const paneKey = useBotHostRead(chatTreeRead, owner, select)
  return owner ? paneKey : undefined
}
