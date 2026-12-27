import type { Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { isDesktopOwnChatHome, isLocalBotOwner } from '../desktop-bot-home'
import type { BotItemChatTarget } from './bot-item-chat-target'

/** A chat's name as a group's rows say it: Home Chat, else its title. */
export function botItemChatName(
  chat: Pick<BotItem['chat'], 'title' | 'kind' | 'id'>,
  t: Translate,
  bot?: Bot | null
): string {
  if (bot && isLocalBotOwner(bot)) {
    return isDesktopOwnChatHome(bot, chat.id)
      ? t('bots.items.homeChat', 'Home Chat')
      : chat.id === bot.chatSessionId
        ? t('bots.items.chatFallback', 'Chat')
        : (chat.title ?? t('bots.items.chatFallback', 'Chat'))
  }
  return chat.kind === 'home'
    ? t('bots.items.homeChat', 'Home Chat')
    : (chat.title ?? t('bots.items.chatFallback', 'Chat'))
}

export function botItemTargetChatName(
  bot: Bot,
  item: BotItem,
  target: BotItemChatTarget,
  t: Translate
): string {
  return botItemChatName(
    {
      ...item.chat,
      id: target.sessionId ?? item.chat.id,
      kind: target.isHome ? 'home' : item.chat.kind
    },
    t,
    bot
  )
}
