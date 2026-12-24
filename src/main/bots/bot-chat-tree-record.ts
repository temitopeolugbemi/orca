import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { defaultAgentChatLabel } from '../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { botChatPreviewText } from '../../shared/bots/bot-chat-preview-text'
import { BOT_CHAT_TITLE, HOME_CHAT_TITLE } from '../../shared/bots/bot-chat-tree-homes'
import type {
  AgentSessionRecordReader,
  LineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { SessionPartyReader } from '../runtime/orchestration/addressing/session-party-reader'
import {
  addressableSessionParty,
  structuredSessionMailReachWith
} from '../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { botChatRecordEmpty } from '../runtime/rpc/methods/bots-chats'
import type { BotChatBaseChat, BotChatBasePartial, BotChatRecordRow } from './bot-chat-tree-base'

// As the chat tabs name an unnamed chat; a host string, like the tab titles it stands beside.
const NEW_CHAT_TITLE = 'New chat'

export function botChatBaseChatOfRow(
  parties: SessionPartyReader,
  store: AgentSessionRecordReader,
  record: AgentSessionConversationView,
  row: BotChatRecordRow,
  /** The chat's lineage walked once, for its live session and its end. */
  running: LineageRunningSession,
  build: BotChatBasePartial
): BotChatBaseChat {
  const live = running.kind === 'unverifiable' ? null : running.record
  // Only a chat that truly ended is closed: one on another host or behind an unverifiable /clear is not.
  const root = store.getRecord(row.id)
  const reach = {
    running: () => running,
    addressable: (id: OrcaSessionId) => Boolean(addressableSessionParty(id, parties))
  }
  const closed = root ? structuredSessionMailReachWith(reach, store, root).kind === 'ended' : false
  // Only the owner's Home is the Home row here; a teammate's lists by its own name until a viewer's
  // projection makes it theirs.
  const ownerView = build.ownerHome !== undefined
  const ownerChat = ownerView && row.homeOf === 'owner'
  const ownerHome = ownerView
    ? build.ownerHome?.kind === 'chat' && row.id === build.rootOf(build.ownerHome.sessionId)
    : row.homeOf === 'owner'
  const whoseHome = ownerHome
    ? 'owner'
    : ownerView && row.homeOf === 'owner'
      ? undefined
      : row.homeOf
  const origin = ownerHome ? { origin: 'home' as const } : build.originBySessionId.get(row.id)
  const preview = botChatPreviewText(row.lastSaid ?? row.lastAsked ?? '')
  return {
    chatId: row.id,
    ...(ownerView ? { kind: 'chat' as const } : {}),
    ...(ownerChat ? { ownerChat: true as const } : {}),
    home: ownerHome,
    ...(whoseHome ? { whoseHome } : {}),
    title: ownerHome
      ? HOME_CHAT_TITLE
      : ownerChat
        ? BOT_CHAT_TITLE
        : row.title ||
          origin?.title ||
          // An unnamed chat keeps the name its tab gave it once the tab closes.
          (root ? defaultAgentChatLabel(root.provider) : NEW_CHAT_TITLE),
    origin: origin?.origin ?? 'side',
    ...(origin && 'label' in origin && origin.label ? { originLabel: origin.label } : {}),
    lastActiveAt: row.lastActivityAt,
    ...(preview ? { preview } : {}),
    paneKey: chatPaneKey(live?.sessionId ?? row.id),
    ...(live && live.sessionId !== row.id ? { liveSessionId: live.sessionId } : {}),
    closed,
    empty:
      !origin &&
      !row.homeOf &&
      !ownerHome &&
      record.sessionId === row.id &&
      botChatRecordEmpty(record)
  }
}
