import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { botChatSessions } from './bot-chat-session'
import { changeOwnerHome, routeBotHome } from './bot-home-routing'
import { botDeliveryBody, type BotChatSender, type BotRunFields } from './bot-chat-delivery'
import { deliverBotCliHome } from './bot-cli-home-delivery'
import { assertBotRunWanted } from './bot-run-message-body'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'

export function routeBotHomeDeliveries(
  runtime: OrcaRuntimeService,
  chats: ReturnType<typeof botChatSessions>
) {
  const withHome = <T>(
    botId: string,
    of: BotHomeOf,
    work: (sessionId: string, current: () => void) => Promise<T> | T
  ) =>
    routeBotHome(
      runtime,
      botId,
      of,
      (current) => chats.withChat(botId, of, (id) => work(id, current)),
      (home, current) => work(home.sessionId, current)
    )
  const guarded = (
    run: BotRunFields | undefined,
    current: () => void,
    admitted: () => void
  ): BotRunFields => ({
    ...run,
    admitted: (send) => {
      admitted()
      run?.admitted?.(send)
    },
    beforeDelivery: () => {
      current()
      assertBotRunWanted(run)
      return true
    }
  })
  const sendToChat = (
    botId: string,
    of: BotHomeOf,
    text: string,
    from?: BotChatSender,
    run?: BotRunFields
  ) =>
    routeBotHome(
      runtime,
      botId,
      of,
      (current, admitted) =>
        chats.sendToChat(botId, of, text, from, guarded(run, current, admitted)),
      (home, current, admitted) => {
        if (home.kind === 'chat') {
          return chats.sendToSession(
            botId,
            home.sessionId,
            text,
            guarded(run, current, admitted),
            from
          )
        }
        assertBotRunWanted(run)
        current()
        const operationId = run?.messageId ?? mintAgentSessionOperationId(Date.now())
        const sent = deliverBotCliHome(
          runtime,
          botId,
          home.sessionId,
          botDeliveryBody(text, from, run),
          operationId
        )
        run?.admitted?.({
          sessionId: home.sessionId,
          clientMessageId: operationId,
          fingerprint: sent.fingerprint
        })
        return sent
      }
    )
  return {
    ...chats,
    reset: (botId: string, of: BotHomeOf) =>
      of === 'owner'
        ? changeOwnerHome(runtime, botId, () => chats.reset(botId, of))
        : chats.reset(botId, of),
    withHome,
    ensureHome: (botId: string, of: BotHomeOf) => withHome(botId, of, (id) => id),
    sendToChat,
    sendCardAnswer: (
      botId: string,
      sessionId: string | undefined,
      text: string,
      sending: () => void
    ) => {
      if (sessionId) {
        return chats.sendCardAnswer(botId, sessionId, text, sending)
      }
      return routeBotHome(
        runtime,
        botId,
        'owner',
        (current, admitted) =>
          chats.sendCardAnswer(
            botId,
            undefined,
            text,
            sending,
            guarded(undefined, current, admitted)
          ),
        (home, current, admitted) => {
          if (home.kind === 'chat') {
            return chats.sendCardAnswer(
              botId,
              home.sessionId,
              text,
              sending,
              guarded(undefined, current, admitted)
            )
          }
          current()
          sending()
          return Promise.resolve(
            deliverBotCliHome(
              runtime,
              botId,
              home.sessionId,
              botDeliveryBody(text, 'card-answer'),
              mintAgentSessionOperationId(Date.now())
            )
          )
        }
      )
    }
  }
}
