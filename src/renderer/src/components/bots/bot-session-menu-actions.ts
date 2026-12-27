import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callBotRpc } from '@/lib/bot-hosts'
import { refreshBotHost } from '@/lib/bot-host-refresh'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { openBotCliPane } from './bot-cli-pane-open'
import { botErrorMessage } from './bot-presentation'
import { canLaunchBotCliSession, canMakeBotSessionHome } from './bot-session-menu-eligibility'

export async function makeBotSessionHome(bot: Bot, chat: BotChatTreeChat): Promise<void> {
  if (!canMakeBotSessionHome(bot, chat)) {
    return
  }
  try {
    await callBotRpc(bot, 'bots.home.switch', {
      botId: bot.id,
      home: { kind: chat.kind === 'cli' ? 'cli' : 'chat', sessionId: chat.chatId }
    })
    await refreshBotHost(bot.hostId)
  } catch (error) {
    toast.error(botErrorMessage(error))
  }
}

export async function launchBotCliSession(bot: Bot, workspaceId?: string): Promise<void> {
  if (!canLaunchBotCliSession(bot, workspaceId)) {
    return
  }
  try {
    const { paneKey } = await callBotRpc<{ paneKey: string }>(bot, 'bots.cli.launch', {
      botId: bot.id
    })
    if (!openBotCliPane(bot, paneKey)) {
      throw new Error(
        translate('bots.chats.cliUnavailable', 'This CLI session could not be opened.')
      )
    }
    await refreshBotHost(bot.hostId)
  } catch (error) {
    toast.error(botErrorMessage(error))
  }
}
