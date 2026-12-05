import { useAppStore } from '@/store'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { openBotCliHome } from '@/lib/bots/bot-cli-home-terminal'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { requestNativeChatComposerFocus } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { opensBotCliHome } from '../../../../shared/bots/bot-cli-home'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'

// Cmd+K asks the opened destination's composer or terminal for focus outright; the sidebar reveal waits on that focus.

/** The workspace's active tab: a home without its own chat yet shows whatever it last had open. */
export function activeTabOf(workspaceId: string): string | null {
  return useAppStore.getState().activeTabIdByWorktree[workspaceId] ?? null
}

/** The group's room tab, as its open just showed or added it. */
export function roomTabOf(group: Pick<BotGroup, 'id' | 'folderWorkspaceId'>): string | null {
  const tabs =
    useAppStore.getState().unifiedTabsByWorktree[folderWorkspaceKey(group.folderWorkspaceId)]
  return tabs?.find((tab) => tab.contentType === 'room' && tab.entityId === group.id)?.id ?? null
}

/** A tab with no chat composer ignores the request; one that mounts later takes it when it does. */
export function requestOpenedChatFocus(tabId: string | null): void {
  if (tabId) {
    requestNativeChatComposerFocus(tabId)
  }
}

export async function openPaletteBot(
  ref: Bot,
  current: () => boolean
): Promise<{ tabId: string | null; leafId?: string; terminal: boolean } | null> {
  const bot = readHostBots(ref.hostId).find((entry) => entry.id === ref.id)
  if (!bot || !current()) {
    return null
  }
  if (opensBotCliHome(bot)) {
    const opened = await openBotCliHome(bot, 'command_palette', current)
    return opened ? { ...opened, terminal: true } : null
  }
  if (!(await openBotHomeTab(bot, { current }))) {
    return null
  }
  return {
    tabId: bot.chatSessionId
      ? structuredAgentSessionTabId(bot.chatSessionId)
      : activeTabOf(folderWorkspaceKey(bot.folderWorkspaceId)),
    terminal: false
  }
}

/** Focus in the opened tab outright: the terminal's, or the chat's composer. */
export function requestOpenedBotFocus(
  tabId: string,
  terminal: boolean,
  leafId?: string,
  shouldFocus?: () => boolean
): void {
  if (terminal) {
    focusTerminalTabSurface(tabId, leafId, {
      shouldFocus: () => shouldFocus?.() !== false && useAppStore.getState().activeTabId === tabId
    })
  } else {
    requestOpenedChatFocus(tabId)
  }
}

/** The bot as its host lists it now, by host and id; null once it's gone. */
export function readListedBot(
  bot: Pick<Bot, 'hostId' | 'id'>
): { kind: 'bot'; paused: boolean; hostId: ExecutionHostId } | null {
  const live = readHostBots(bot.hostId).find((candidate) => candidate.id === bot.id)
  return live ? { kind: 'bot', paused: live.paused, hostId: bot.hostId } : null
}

/** The group as its host lists it now; null once it's gone. */
export function readListedGroup(
  group: Pick<BotGroup, 'hostId' | 'id'>
): { kind: 'group'; paused: false; hostId: ExecutionHostId } | null {
  const live = readBotGroups().some(
    (candidate) => candidate.hostId === group.hostId && candidate.id === group.id
  )
  return live ? { kind: 'group', paused: false, hostId: group.hostId } : null
}
