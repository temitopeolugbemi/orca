import type { BotHomeSession } from '../../shared/bots/bot-home-session'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { callBots, findBot } from './bot'

export const BOT_HOME_HANDLERS: Record<string, CommandHandler> = {
  'bot home switch': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const sessionId = getRequiredStringFlag(flags, 'session')
    const bot = await findBot(client, selector)
    const result = await callBots<BotHomeSession>(client, 'bots.home.switch', {
      botId: bot.id,
      home: { kind: 'cli', sessionId }
    })
    const home = { kind: result.result.kind, sessionId: result.result.sessionId }
    printResult(
      { ...result, result: home },
      json,
      (value) => `Switched ${bot.name}'s Home to CLI session: ${value.sessionId}`
    )
  }
}
