import { useCallback, useSyncExternalStore } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botRefKey } from '@/lib/bot-hosts'
import { isLocalBotOwner } from './desktop-bot-home'
import { chatTreeRead } from './bot-chat-tree-read'

export function useCachedBotCliTab(
  bot: Bot | null,
  workspaceId: string,
  tabId: string | null
): boolean {
  const owner =
    bot && isLocalBotOwner(bot) && workspaceId === folderWorkspaceKey(bot.folderWorkspaceId)
      ? bot
      : null
  const id = tabId ? owner?.id : undefined
  const hostId = tabId ? owner?.hostId : undefined
  const subscribe = useCallback(
    (listener: () => void) =>
      id && hostId ? chatTreeRead.subscribe({ id, hostId }, listener) : () => {},
    [id, hostId]
  )
  const snapshot = () => {
    const tree = id && hostId ? chatTreeRead.snapshot(botRefKey({ id, hostId })) : null
    return (
      tree?.chats.some(
        (row) =>
          row.kind === 'cli' &&
          row.sessionLive === true &&
          !!row.paneKey &&
          parsePaneKey(row.paneKey)?.tabId === tabId
      ) ?? false
    )
  }
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}
