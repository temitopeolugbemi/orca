import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeBotChats } from './bot-chat-session'
import { failureHeldChat, type HeldChat } from './bot-held-chat-request'
import { botHomeMailbox } from './bot-home-mailbox'
export { rememberBotHomeMail } from './bot-home-mail-routing'

export function admitHomeRequest<T>(
  runtime: OrcaRuntimeService,
  botId: string,
  of: BotHomeOf,
  admit: (address: string, reserved: boolean, held: HeldChat | null) => { receipt: T }
): Promise<T> {
  return runtimeBotChats(runtime).withHome(botId, of, async (sessionId, current) => {
    const held = await failureHeldChat(runtime, sessionId, true)
    current()
    return admit(botHomeMailbox(sessionId), false, held).receipt
  })
}
