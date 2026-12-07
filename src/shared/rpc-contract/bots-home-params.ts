import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'
import { BotHomeSessionSchema } from '../bots/bot-home-session'

export const BotHomeSwitch = lazyZodSchema(() =>
  z.object({ botId: requiredString('botId is required'), home: BotHomeSessionSchema }).strict()
)
