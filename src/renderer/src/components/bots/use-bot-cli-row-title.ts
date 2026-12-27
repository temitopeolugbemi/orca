import { useAppStore } from '@/store'
import { useLiveTerminalTabTitle } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { resolveTerminalTabTitle } from '../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { stripLeadingAgentTitleDecoration } from '../../../../shared/agent-status/title/agent-title-decoration'
import { isLocalBotOwner } from './desktop-bot-home'

export function useBotCliRowTitle(
  bot: Bot,
  chat: BotChatTreeChat,
  workspaceId?: string
): string | null {
  const t = useTranslate()
  const workspace = folderWorkspaceKey(bot.folderWorkspaceId)
  const ownerCli =
    chat.kind === 'cli' && isLocalBotOwner(bot) && (!workspaceId || workspaceId === workspace)
  const tabId =
    ownerCli && chat.sessionLive === true && chat.paneKey
      ? parsePaneKey(chat.paneKey)?.tabId
      : undefined
  const tab = useAppStore((state) =>
    tabId ? state.tabsByWorktree[workspace]?.find((candidate) => candidate.id === tabId) : undefined
  )
  const liveTitle = useLiveTerminalTabTitle(tab?.id, tab?.title ?? '')
  const generatedTitlesEnabled = useAppStore(
    (state) => state.settings?.tabAutoGenerateTitle === true
  )
  if (!ownerCli) {
    return null
  }
  if (chat.origin === 'home') {
    return t('bots.chats.homeTitle', 'Home')
  }
  const title = tab
    ? resolveTerminalTabTitle({ ...tab, title: liveTitle }, generatedTitlesEnabled)
    : ''
  return stripLeadingAgentTitleDecoration(title).trim() || t('bots.chats.cliSession', 'CLI session')
}
