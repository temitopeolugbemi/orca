import { botRefKey } from '@/lib/bot-hosts'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '@/store'
import {
  isBotHomeTab,
  type BotHomeTabAddress,
  type HomeAgent
} from '../../../../shared/bots/bot-home-tab'
import { botHomeSession } from '../../../../shared/bots/bot-home-session'
import { isLocalBotOwner } from './desktop-bot-home'
import { chatTreeRead } from './bot-chat-tree-read'

/** Undefined preserves the shared/paired/person and phone Chat contract. */
export function readDesktopHomeTabAddress(
  bot: HomeAgent | null,
  workspaceId?: string
): BotHomeTabAddress | null | undefined {
  if (!bot?.hostId || !isLocalBotOwner({ ...bot, hostId: bot.hostId })) {
    return undefined
  }
  const owner = workspaceId
    ? resolveOwner(useAppStore.getState(), { workspaceId, hostId: bot.hostId })
    : null
  if (owner?.kind === 'resolved' && owner.owner.endpoint.kind === 'environment') {
    return undefined
  }
  const home = botHomeSession(bot)
  if (home?.kind !== 'cli') {
    return home
  }
  const tree = bot.id ? chatTreeRead.snapshot(botRefKey({ id: bot.id, hostId: bot.hostId })) : null
  const row = tree?.chats.find(
    (chat) => chat.kind === 'cli' && chat.chatId === home.sessionId && chat.sessionLive === true
  )
  return { ...home, paneKey: row?.paneKey ?? null }
}

export function isDesktopBotHomeTab(
  tab: Parameters<typeof isBotHomeTab>[0],
  bot: HomeAgent | null,
  paneKey?: string | null
): boolean {
  const address = readDesktopHomeTabAddress(bot, tab.worktreeId)
  return isBotHomeTab(
    tab,
    bot,
    address?.kind === 'cli' && paneKey !== undefined ? { ...address, paneKey } : address
  )
}
