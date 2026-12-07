import type { ConversationBots } from '../external-conversations/external-conversation-bots'
import { connectorTurnBody } from '../external-conversations/external-conversation-chat-send'
import { chatLink } from '../external-conversations/external-conversation-chat-delivery'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { routeBotHome, requireHomeBot } from './bot-home-routing'
import { runtimeBotChats } from './bot-chat-session'
import { deliverBotCliHome } from './bot-cli-home-delivery'

export function botHomeConnectorDelivery(
  runtime: OrcaRuntimeService
): NonNullable<ConversationBots['deliverHome']> {
  return (botId, key, message, chat, cliAdmitted) =>
    routeBotHome(
      runtime,
      botId,
      'owner',
      (current, admitted) =>
        runtimeBotChats(runtime).withChat(botId, 'owner', (id) => chat(id, current, admitted)),
      (home, current, admitted) => {
        if (home.kind === 'chat') {
          return chat(home.sessionId, current, admitted)
        }
        current()
        if (message.signal.aborted) {
          throw new Error('Connector delivery aborted')
        }
        const bot = requireHomeBot(runtime, botId)
        const link = chatLink(key, {
          worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
          sessionId: home.sessionId,
          agent: 'claude',
          bot: { kind: 'bot-chat', botId }
        })
        const body = connectorTurnBody(link, message)
        deliverBotCliHome(
          runtime,
          botId,
          home.sessionId,
          body,
          `connector:${key.source}:${key.externalId}:${message.deliveryId}`
        )
        cliAdmitted(home.sessionId)
        return { outcome: 'accepted' as const }
      }
    )
}
