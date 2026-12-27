import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { cancelPendingChatOpen } from '@/lib/agent-session/open/chat-open-intent'
import type { Bot } from '../../../../shared/bot-types'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export function openBotCliPane(
  bot: Pick<Bot, 'folderWorkspaceId' | 'hostId'>,
  paneKey: string | undefined
): boolean {
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (!pane) {
    return false
  }
  cancelPendingBotThreadOpen()
  cancelPendingChatOpen()
  return revealTerminalPane({
    worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
    tabId: pane.tabId,
    leafId: pane.leafId,
    executionHostId: bot.hostId
  })
}
