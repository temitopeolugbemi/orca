// Local Home pins reconcile after restore; a paired server that keeps the Home rule owns its pages, older ones keep the existing placement.
import { useEffect } from 'react'
import type { StoreApi } from 'zustand'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { readBots, readBotsEnabled, subscribeToBotChanges } from '@/lib/bot-catalog'
import { botHomeRuleApplies } from '@/lib/bot-host-capability'
import { runtimeStatusSubscriptionsFor } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import type { Bot } from '../../../../shared/bot-types'
import {
  isBotHomeTab,
  isBotSideChatTab,
  isHostedBotChatTab,
  selectLocalBotHomeTabs,
  type HomeAgent,
  type HostlessChatsAreLocal
} from '../../../../shared/bots/bot-home-tab'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { collectTabGroupLayoutGroupIds } from '../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import { readDesktopHomeTabAddress } from './bot-home-tab-address'
import { chatTreeRead } from './bot-chat-tree-read'
import { desktopBotHome, isLocalBotOwner } from './desktop-bot-home'
import { botRefKey } from '@/lib/bot-hosts'

type TabPlacementState = Pick<
  AppState,
  'unifiedTabsByWorktree' | 'groupsByWorktree' | 'layoutByWorktree'
>

export type BotHomeTabMove =
  | { kind: 'group'; tabId: string; groupId: string }
  | { kind: 'order'; groupId: string; tabOrder: string[] }

/** What puts Home first in the top-left group holding tabs; null when it is there or not open. */
export function botHomeTabMove(
  state: TabPlacementState,
  worktreeId: string,
  bot: Pick<Bot, 'chatSessionId' | 'hostId' | 'folderWorkspaceId'> & HomeAgent,
  hostlessAreLocal?: HostlessChatsAreLocal
): BotHomeTabMove | null {
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const home =
    bot.hostId === LOCAL_EXECUTION_HOST_ID
      ? selectLocalBotHomeTabs(
          tabs,
          bot,
          hostlessAreLocal,
          readDesktopHomeTabAddress(bot, worktreeId)
        )?.home
      : // Only a tab stamped with this bot's host is its Home: never one saved without a host or another host's.
        tabs.find((tab) => isHostedBotChatTab(tab, bot) && isBotHomeTab(tab, bot))
  const groups = state.groupsByWorktree[worktreeId] ?? []
  if (!home) {
    return null
  }
  const byId = new Map(groups.map((group) => [group.id, group]))
  const inLayoutOrder = [...collectTabGroupLayoutGroupIds(state.layoutByWorktree[worktreeId])]
    .flatMap((id) => byId.get(id) ?? [])
    .concat(groups)
  // An empty split is still choosing what to show; Home joins it only once it holds a tab.
  const target = inLayoutOrder.find((group) => group.tabOrder.length > 0)
  if (!target) {
    return null
  }
  if (!target.tabOrder.includes(home.id)) {
    return { kind: 'group', tabId: home.id, groupId: target.id }
  }
  return target.tabOrder[0] === home.id
    ? null
    : {
        kind: 'order',
        groupId: target.id,
        tabOrder: [home.id, ...target.tabOrder.filter((id) => id !== home.id)]
      }
}

function placeBotHomeTabsOnce(store: StoreApi<AppState>): void {
  for (const bot of readBots()) {
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    if (!bot.chatSessionId) {
      continue
    }
    // Its host publishes Home's place and pin; moving it here too would fight that host's snapshots.
    if (
      bot.hostId !== LOCAL_EXECUTION_HOST_ID &&
      botHomeRuleApplies(bot, runtimeStatusSubscriptionsFor(store).readStatuses())
    ) {
      continue
    }
    // A focused duplicate hands focus to Home only after Home's final move, which keeps the destination's selection.
    let focusHomeId: string | null = null
    // Tab moves leave the workspace records alone, so one answer serves the whole pass.
    const hostlessAreLocal = hostlessChatsAreLocal(store.getState(), worktreeId)
    if (bot.hostId === LOCAL_EXECUTION_HOST_ID) {
      const state = store.getState()
      if (!state.workspaceSessionReady) {
        continue
      }
      const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
      const address = readDesktopHomeTabAddress(bot, worktreeId)
      for (const tab of tabs) {
        if (tab.isPinned && isBotSideChatTab(tab, bot, hostlessAreLocal, address)) {
          store.getState().unpinTab(tab.id, { recordInteraction: false })
        }
      }
      const selection = selectLocalBotHomeTabs(tabs, bot, hostlessAreLocal, address)
      if (!selection) {
        continue
      }
      const { home, duplicates } = selection
      for (const duplicate of duplicates) {
        const focusedDuplicate =
          state.activeGroupIdByWorktree[worktreeId] === duplicate.groupId &&
          state.groupsByWorktree[worktreeId]?.some(
            (group) => group.id === duplicate.groupId && group.activeTabId === duplicate.id
          )
        if (focusedDuplicate) {
          focusHomeId = home.id
        }
        store.getState().closeUnifiedTab(duplicate.id, {
          preserveAgentSession: true,
          preserveWorktreeSelection: true,
          recordInteraction: false
        })
      }
      if (!home.isPinned) {
        store.getState().pinTab(home.id, { recordInteraction: false })
      }
    }
    const move = botHomeTabMove(store.getState(), worktreeId, bot, hostlessAreLocal)
    if (move?.kind === 'group') {
      store
        .getState()
        .moveUnifiedTabToGroup(move.tabId, move.groupId, { index: 0, recordInteraction: false })
    } else if (move) {
      store.getState().reorderUnifiedTabs(move.groupId, move.tabOrder, { recordInteraction: false })
    }
    if (focusHomeId) {
      store.getState().activateTab(focusHomeId, { worktreeId, recordFocus: false })
    }
  }
}

function createBotHomeTabPlacer(store: StoreApi<AppState>): () => void {
  let running = false
  return () => {
    if (running || !readBotsEnabled()) {
      return
    }
    running = true
    try {
      placeBotHomeTabsOnce(store)
    } finally {
      running = false
    }
  }
}

/** Puts Home back after any change to tabs, groups or splits, whatever made it: drags, closes, restores, opens. */
export function installBotHomeTabPlacement(store: StoreApi<AppState> = useAppStore): () => void {
  const place = createBotHomeTabPlacer(store)
  const reads = new Map<string, { sessionId: string; stop: () => void }>()
  const refresh = (): void => {
    const watching = new Set<string>()
    for (const bot of readBotsEnabled() ? readBots() : []) {
      const home = desktopBotHome(bot)
      if (!isLocalBotOwner(bot) || home?.kind !== 'cli') {
        continue
      }
      const key = botRefKey(bot)
      watching.add(key)
      if (reads.get(key)?.sessionId !== home.sessionId) {
        reads.get(key)?.stop()
        reads.set(key, { sessionId: home.sessionId, stop: chatTreeRead.subscribe(bot, place) })
        chatTreeRead.request(bot)
      }
    }
    for (const [key, read] of reads) {
      if (!watching.has(key)) {
        read.stop()
        reads.delete(key)
      }
    }
    place()
  }
  const stopStore = store.subscribe((state, previous) => {
    if (
      state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree ||
      state.groupsByWorktree !== previous.groupsByWorktree ||
      state.layoutByWorktree !== previous.layoutByWorktree ||
      state.workspaceSessionReady !== previous.workspaceSessionReady ||
      // Hostless chats are claimed from these records, which can arrive after the tabs.
      selectFolderWorkspaces(state) !== selectFolderWorkspaces(previous) ||
      state.projectGroups !== previous.projectGroups ||
      state.restoredRuntimeHostIdByWorkspaceSessionKey !==
        previous.restoredRuntimeHostIdByWorkspaceSessionKey
    ) {
      place()
    }
  })
  const stopBots = subscribeToBotChanges(refresh)
  refresh()
  return () => {
    stopStore()
    stopBots()
    reads.forEach((read) => read.stop())
  }
}

export function useBotHomeTabPlacement(): void {
  useEffect(() => installBotHomeTabPlacement(), [])
}
