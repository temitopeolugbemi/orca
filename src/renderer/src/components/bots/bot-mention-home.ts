import type { Bot } from '../../../../shared/bot-types'
import type { BotChatRow } from '../../../../shared/bots/bot-chat-row'
import type { Translate } from '@/i18n/use-translate'
import { desktopBotHome, isLocalBotOwner } from './desktop-bot-home'

export function botMentionRowIsHome(
  bot: Bot,
  row: Pick<BotChatRow, 'id' | 'kind' | 'home'>
): boolean {
  if (!isLocalBotOwner(bot)) {
    return row.home
  }
  const home = desktopBotHome(bot)
  return home?.kind === (row.kind ?? 'chat') && home?.sessionId === row.id
}

export function botMentionRowTitle(bot: Bot, row: BotChatRow, t: Translate): string {
  if (botMentionRowIsHome(bot, row)) {
    return isLocalBotOwner(bot) && row.kind === 'cli'
      ? t('bots.tabs.homeTitle', 'Home')
      : t('bots.chats.home', 'Home Chat')
  }
  if (isLocalBotOwner(bot) && row.id === bot.chatSessionId) {
    return t('bots.items.chatFallback', 'Chat')
  }
  return row.title || t('bots.chats.untitled', 'New chat')
}
