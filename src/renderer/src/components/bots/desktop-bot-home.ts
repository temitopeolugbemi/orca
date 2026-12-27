import type { Bot } from '../../../../shared/bot-types'
import type { BotOnHost } from '@/lib/bot-hosts'
import { botHomeSession, type BotHomeSession } from '../../../../shared/bots/bot-home-session'
import { parseRoutableExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { botHomeOfSession, type BotHomeOf } from '../../../../shared/bots/bot-home-of'

export function isLocalBotOwner(bot: Pick<Bot, 'shareViewer'> & BotOnHost): boolean {
  return !bot.shareViewer && parseRoutableExecutionHostId(bot.hostId)?.kind === 'local'
}

export function desktopBotHome(
  bot: Pick<Bot, 'home' | 'chatSessionId' | 'shares' | 'shareViewer'> & BotOnHost
): BotHomeSession | null {
  if (isLocalBotOwner(bot)) {
    return botHomeSession(bot)
  }
  return bot.chatSessionId ? { kind: 'chat', sessionId: bot.chatSessionId } : null
}

export function isDesktopOwnChatHome(
  bot:
    | (Pick<Bot, 'chatSessionId'> & Partial<Pick<Bot, 'home' | 'shareViewer'>> & Partial<BotOnHost>)
    | null,
  sessionId: string
): boolean {
  if (!bot) {
    return false
  }
  if (bot.hostId === 'local' && !bot.shareViewer) {
    const home = botHomeSession(bot)
    return home?.kind === 'chat' && home.sessionId === sessionId
  }
  return bot.chatSessionId === sessionId
}

export function desktopBotHomeOfSession(
  bot: Parameters<typeof desktopBotHome>[0],
  sessionId: string
): BotHomeOf | null {
  const legacy = botHomeOfSession(bot, sessionId)
  if (!isLocalBotOwner(bot)) {
    return legacy
  }
  return isDesktopOwnChatHome(bot, sessionId) ? 'owner' : legacy === 'owner' ? null : legacy
}

export function desktopHomeChatSessionId(bot: Parameters<typeof desktopBotHome>[0]): string | null {
  const home = desktopBotHome(bot)
  return home?.kind === 'chat' ? home.sessionId : null
}
