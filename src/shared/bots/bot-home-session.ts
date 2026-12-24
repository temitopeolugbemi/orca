import { z } from 'zod'
import type { Bot } from '../bot-types'
import { botHome, type BotHomeOf } from './bot-home-of'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BotHomeSessionSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum(['chat', 'cli']),
    sessionId: z.string().min(1)
  })
)

export type BotHomeSession = z.infer<typeof BotHomeSessionSchema>

type HomeBot = Pick<Bot, 'home' | 'chatSessionId' | 'shares' | 'shareViewer'>

export function botHomeSession(bot: HomeBot, of: BotHomeOf = 'owner'): BotHomeSession | null {
  if (of === 'owner' && !bot.shareViewer && bot.home) {
    return bot.home
  }
  const sessionId = botHome(bot, of)
  return sessionId ? { kind: 'chat', sessionId } : null
}

export function isOwnerBotHomeSession(bot: HomeBot, session: BotHomeSession): boolean {
  const home = botHomeSession(bot)
  return !bot.shareViewer && home?.kind === session.kind && home.sessionId === session.sessionId
}
