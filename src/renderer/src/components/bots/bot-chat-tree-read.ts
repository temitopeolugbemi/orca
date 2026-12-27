import { BOT_WORK_KINDS } from '../../../../shared/bots/bot-change-scope'
import type { BotChatTreeRead } from '../../../../shared/bots/bot-chat-tree'
import { createBotHostRead } from './bot-host-read-store'

/** Work changes come in bursts, so reads start at most this often. */
const CHAT_TREE_MIN_READ_GAP_MS = 1000

// One read per bot for the panel and the sidebar alike; kept, so unfolding a bot again shows its chats at once.
export const chatTreeRead = createBotHostRead<BotChatTreeRead>(
  'bots.chatTree',
  (result: BotChatTreeRead) => result,
  'Failed to read bot chats:',
  BOT_WORK_KINDS,
  CHAT_TREE_MIN_READ_GAP_MS,
  true
)
