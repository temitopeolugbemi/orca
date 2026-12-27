import { toast } from 'sonner'
import { callBotRpc } from '@/lib/bot-hosts'
import { openBotHomeTab } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatRow } from '../../../../shared/bots/bot-chat-row'
import { desktopBotHome, isLocalBotOwner } from './desktop-bot-home'
import { openBotCliSession } from './bot-cli-session-open'
import { openBotSession } from './bot-session-open'
import { botErrorMessage } from './bot-presentation'

export async function openBotRequestSession(bot: Bot, sessionId?: string | null): Promise<void> {
  try {
    if (!sessionId || sessionId === desktopBotHome(bot)?.sessionId) {
      await openBotHomeTab(bot)
      return
    }
    if (isLocalBotOwner(bot)) {
      const { chats } = await callBotRpc<{ chats: BotChatRow[] }>(bot, 'bots.chats', {
        botId: bot.id,
        all: true
      })
      if (chats.find((chat) => chat.id === sessionId)?.kind === 'cli') {
        await openBotCliSession(bot, sessionId)
        return
      }
    }
    openBotSession(bot, sessionId)
  } catch (error) {
    toast.error(botErrorMessage(error))
  }
}
