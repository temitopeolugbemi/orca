import { defineMethod } from '../core'
import { BotHomeSwitch } from '../../../../shared/rpc-contract/bots-home-params'
import { switchBotHome } from '../../../bots/bot-home-routing'

export const BOT_HOME_METHODS = [
  defineMethod({
    name: 'bots.home.switch',
    permission: 'workspace',
    share: 'not-shared',
    params: BotHomeSwitch,
    handler: (params, context) => switchBotHome(context, params.botId, params.home)
  })
]
