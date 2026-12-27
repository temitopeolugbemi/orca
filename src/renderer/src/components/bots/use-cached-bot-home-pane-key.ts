import { useCallback, useSyncExternalStore } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { botRefKey } from '@/lib/bot-hosts'
import { desktopBotHome } from './desktop-bot-home'
import { chatTreeRead } from './bot-chat-tree-read'

/** A host read follows the shared tree without starting another read of itself. */
export function useCachedBotHomePaneKey(bot: Bot | null): string | null {
  const home = bot ? desktopBotHome(bot) : null
  const sessionId = home?.kind === 'cli' ? home.sessionId : null
  const id = sessionId ? bot?.id : undefined
  const hostId = sessionId ? bot?.hostId : undefined
  const subscribe = useCallback(
    (listener: () => void) =>
      id && hostId ? chatTreeRead.subscribe({ id, hostId }, listener) : () => {},
    [id, hostId]
  )
  const snapshot = useCallback(() => {
    const tree = id && hostId ? chatTreeRead.snapshot(botRefKey({ id, hostId })) : null
    return (
      tree?.chats.find(
        (row) => row.kind === 'cli' && row.chatId === sessionId && row.sessionLive === true
      )?.paneKey ?? null
    )
  }, [id, hostId, sessionId])
  const cliPane = useSyncExternalStore(subscribe, snapshot, snapshot)
  return home?.kind === 'chat' ? chatPaneKey(home.sessionId) : cliPane
}
