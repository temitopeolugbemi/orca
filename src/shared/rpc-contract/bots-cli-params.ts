import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'

export const BotCliLaunch = lazyZodSchema(() =>
  z.object({ botId: requiredString('botId is required') }).strict()
)
export const BotCliStatus = lazyZodSchema(() =>
  z.object({ sessionId: requiredString('sessionId is required') }).strict()
)
