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

export function botHomeSession(bot: Bot, of: BotHomeOf = 'owner'): BotHomeSession | null {
  if (of === 'owner' && !bot.shareViewer && bot.home) {
    return bot.home
  }
  const sessionId = botHome(bot, of)
  return sessionId ? { kind: 'chat', sessionId } : null
}
