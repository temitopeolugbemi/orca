import type { BotHomeSession } from '../../shared/bots/bot-home-session'
import type { BotControllerDependencies } from './bot-controller'
import { persistBotStore, requireBotStore, requireStoredBot } from './bot-controller-store'
export type { BotHomeSession }

export async function saveBotHome(
  deps: BotControllerDependencies,
  botId: string,
  home: BotHomeSession
) {
  const store = requireBotStore(deps.getStore())
  const bot = requireStoredBot(store, botId)
  const next = { ...bot, home, updatedAt: Date.now() }
  store.saveBot(next)
  await persistBotStore(store).catch((error: unknown) => {
    store.saveBot(bot)
    throw error
  })
  deps.notifyBotsWritten(false)
  deps.notifyBotHomeChanged?.(botId)
  return next
}
