import type { AgentSessionCli } from '../../shared/agent-session/lifecycle/records/agent-session-cli'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { callBots, findBot } from './bot'

type BotCliSessionResult = Omit<AgentSessionCli, 'spawnToken' | 'daemonInstance'> & {
  sessionId: string
  kind: 'cli'
  lease: string
  live?: boolean
  alerts?: string[]
  tools?: { servers: string[]; appBound: boolean }
}

function publicSession(value: BotCliSessionResult): BotCliSessionResult {
  return {
    sessionId: value.sessionId,
    kind: value.kind,
    botId: value.botId,
    ptyId: value.ptyId,
    terminal: value.terminal,
    paneKey: value.paneKey,
    startedAt: value.startedAt,
    endedAt: value.endedAt,
    lease: value.lease,
    ...(value.live !== undefined ? { live: value.live } : {}),
    ...(value.alerts ? { alerts: value.alerts } : {}),
    ...(value.tools
      ? { tools: { servers: value.tools.servers, appBound: value.tools.appBound } }
      : {})
  }
}

export const BOT_CLI_HANDLERS: Record<string, CommandHandler> = {
  'bot cli launch': async ({ flags, client, json }) => {
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const result = await callBots<BotCliSessionResult>(client, 'bots.cli.launch', {
      botId: bot.id
    })
    printResult(
      { ...result, result: publicSession(result.result) },
      json,
      (value) =>
        `Started ${bot.name}'s CLI session: ${value.sessionId}\nTerminal: ${value.terminal}`
    )
  },
  'bot cli status': async ({ flags, client, json }) => {
    const result = await callBots<BotCliSessionResult>(client, 'bots.cli.status', {
      sessionId: getRequiredStringFlag(flags, 'session')
    })
    printResult({ ...result, result: publicSession(result.result) }, json, (value) =>
      [
        `CLI session: ${value.sessionId}`,
        `Bot: ${value.botId}`,
        `Terminal: ${value.terminal}`,
        `Live: ${value.live ? 'yes' : 'no'}`,
        `Lease: ${value.lease}`,
        `Alerts: ${value.alerts?.join(', ') || 'none'}`
      ].join('\n')
    )
  }
}
