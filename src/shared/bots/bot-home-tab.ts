// The one test for "this tab is the agent's Home": placement, locks and pin rules all ask it.
import type { Bot } from '../bot-types'
import type { Tab } from '../workspace-layout/tab-groups/tab-types'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { workspaceHomeSessionId, workspaceMatchesHostedChatTab } from './workspace-agent-resolution'
import { isPersonWorkspaceKey } from '../workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import { parsePaneKey } from '../workspace-layout/stable-pane-id'
import type { BotHomeSession } from './bot-home-session'

type ChatTab = Pick<Tab, 'contentType' | 'entityId'> & Partial<Pick<Tab, 'worktreeId'>>
export type HomeAgent = Pick<Bot, 'chatSessionId'> &
  Partial<Pick<Bot, 'id' | 'shares' | 'folderWorkspaceId' | 'home' | 'shareViewer'>> & {
    hostId?: ExecutionHostId
  }

export type BotHomeTabAddress = BotHomeSession & { paneKey?: string | null }

/** The agent whose page holds `tab` is `bot`; Home is the chat that workspace's pointer names. */
export function isBotHomeTab(
  tab: ChatTab,
  bot: HomeAgent | null,
  address?: BotHomeTabAddress | null
): boolean {
  if (address !== undefined) {
    if (address?.kind === 'cli') {
      const pane = address.paneKey ? parsePaneKey(address.paneKey) : null
      return (
        pane !== null &&
        tab.contentType === 'terminal' &&
        tab.entityId === pane.tabId &&
        bot?.folderWorkspaceId !== undefined &&
        tab.worktreeId === folderWorkspaceKey(bot.folderWorkspaceId)
      )
    }
    return (
      address?.kind === 'chat' &&
      tab.contentType === 'agent-session' &&
      tab.entityId === address.sessionId
    )
  }
  const homeSessionId = workspaceHomeSessionId(bot, tab.worktreeId)
  return (
    homeSessionId !== null && tab.contentType === 'agent-session' && tab.entityId === homeSessionId
  )
}

type HostedBotHome = Pick<Bot, 'chatSessionId' | 'folderWorkspaceId'> &
  Partial<Pick<Bot, 'id' | 'shares'>> & { hostId: ExecutionHostId }
type HostedChatTab = ChatTab & Pick<Tab, 'worktreeId' | 'executionHostId'>

/** Whether chats saved without a host in the bot's workspace are this app's: only its records can say. */
export type HostlessChatsAreLocal = () => boolean
const NO_HOSTLESS_CHATS: HostlessChatsAreLocal = () => false

/**
 * The dedicated home workspace and owning host identify its chats, never their names or order.
 * A chat saved without a host is a local bot's only when `hostlessAreLocal` vouches for the
 * workspace; a paired or SSH bot never claims one.
 */
export function isHostedBotChatTab(
  tab: HostedChatTab,
  bot: HostedBotHome | null,
  hostlessAreLocal: HostlessChatsAreLocal = NO_HOSTLESS_CHATS
): boolean {
  return (
    bot !== null &&
    tab.contentType === 'agent-session' &&
    (tab.executionHostId || isPersonWorkspaceKey(tab.worktreeId)
      ? workspaceMatchesHostedChatTab(tab, bot)
      : bot.hostId === LOCAL_EXECUTION_HOST_ID &&
        tab.worktreeId === folderWorkspaceKey(bot.folderWorkspaceId) &&
        hostlessAreLocal())
  )
}

export function isLocalBotChatTab(
  tab: HostedChatTab,
  bot: HostedBotHome | null,
  hostlessAreLocal?: HostlessChatsAreLocal
): boolean {
  return bot?.hostId === LOCAL_EXECUTION_HOST_ID && isHostedBotChatTab(tab, bot, hostlessAreLocal)
}

export function isBotSideChatTab(
  tab: HostedChatTab,
  bot: HostedBotHome | null,
  hostlessAreLocal?: HostlessChatsAreLocal,
  address?: BotHomeTabAddress | null
): boolean {
  return (
    workspaceHomeSessionId(bot, tab.worktreeId) != null &&
    isHostedBotChatTab(tab, bot, hostlessAreLocal) &&
    !isBotHomeTab(tab, bot, address)
  )
}

/** Publication precedes age: a preview cannot displace the oldest ready Home. */
export function selectLocalBotHomeTabs(
  tabs: readonly Tab[],
  bot: HostedBotHome,
  hostlessAreLocal?: HostlessChatsAreLocal,
  address?: BotHomeTabAddress | null
): { home: Tab; duplicates: Tab[] } | null {
  const homes = tabs
    .filter(
      (tab) =>
        isBotHomeTab(tab, bot, address) &&
        (address?.kind === 'cli'
          ? bot.hostId === LOCAL_EXECUTION_HOST_ID &&
            (tab.executionHostId === LOCAL_EXECUTION_HOST_ID ||
              (!tab.executionHostId && hostlessAreLocal?.() === true))
          : isLocalBotChatTab(tab, bot, hostlessAreLocal))
    )
    .sort(
      (left, right) =>
        Number(left.isPreview === true) - Number(right.isPreview === true) ||
        left.createdAt - right.createdAt ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    )
  const [home, ...duplicates] = homes
  return home && !home.isPreview
    ? { home, duplicates: home.contentType === 'terminal' ? [] : duplicates }
    : null
}
