import { defineMethod } from '../core'
import { BotCliLaunch, BotCliStatus } from '../../../../shared/rpc-contract/bots-cli-params'
import { launchBotCliSession } from '../../../bots/bot-cli-session'
import { readBotCliSessionStatus } from '../../../bots/bot-cli-session-status'

export const BOT_CLI_METHODS = [
  defineMethod({
    name: 'bots.cli.launch',
    permission: 'workspace',
    share: 'not-shared',
    params: BotCliLaunch,
    handler: (params, context) => launchBotCliSession(context, params.botId)
  }),
  defineMethod({
    name: 'bots.cli.status',
    permission: 'workspace',
    share: 'not-shared',
    params: BotCliStatus,
    handler: (params, context) => readBotCliSessionStatus(context, params.sessionId)
  })
]
