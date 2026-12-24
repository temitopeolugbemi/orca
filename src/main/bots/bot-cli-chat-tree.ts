import type { Bot } from '../../shared/bot-types'
import { agentSessionLeaseAdmitsWriter } from '../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { isOwnerBotHomeSession } from '../../shared/bots/bot-home-session'
import { botChatPreviewText } from '../../shared/bots/bot-chat-preview-text'
import type { BotChatBaseChat } from './bot-chat-tree-base'
import { botCliSessionRecords } from './bot-cli-session-input'

export function botCliChatTreeRows(bot: Bot): BotChatBaseChat[] {
  return botCliSessionRecords().flatMap((record): BotChatBaseChat[] => {
    const cli = record.cli
    if (!cli || cli.botId !== bot.id) {
      return []
    }
    const live = cli.endedAt === null && agentSessionLeaseAdmitsWriter(record.lease)
    const home = isOwnerBotHomeSession(bot, { kind: 'cli', sessionId: record.sessionId })
    const preview = botChatPreviewText(record.lastTurn?.reply ?? record.lastTurn?.prompt ?? '')
    return [
      {
        chatId: record.sessionId,
        kind: 'cli',
        sessionLive: live,
        home,
        ...(home ? { whoseHome: 'owner' } : {}),
        title: home ? 'Home' : record.conversationName || 'CLI session',
        origin: home ? 'home' : 'side',
        lastActiveAt: record.lastTurn?.at ?? record.updatedAt,
        ...(preview ? { preview } : {}),
        paneKey: cli.paneKey,
        closed: !live,
        empty: false
      }
    ]
  })
}
