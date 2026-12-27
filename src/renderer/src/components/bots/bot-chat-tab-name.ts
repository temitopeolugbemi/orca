import type { Bot } from '../../../../shared/bot-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AgentSessionConversationName } from '../../../../shared/agent-session/agent-session-wire'
import { BOT_HOME_NAME } from '../../../../shared/bots/bot-home-of'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Translate } from '@/i18n/use-translate'
import { isDesktopOwnChatHome, isLocalBotOwner } from './desktop-bot-home'

type ChatTab = Pick<Tab, 'entityId' | 'worktreeId' | 'executionHostId'>

export function isDesktopPermanentChatAwayFromHome(tab: ChatTab, bot: Bot | null): boolean {
  return (
    bot !== null &&
    isLocalBotOwner(bot) &&
    tab.worktreeId === folderWorkspaceKey(bot.folderWorkspaceId) &&
    (!tab.executionHostId || tab.executionHostId === bot.hostId) &&
    tab.entityId === bot.chatSessionId &&
    !isDesktopOwnChatHome(bot, tab.entityId)
  )
}

export function desktopBotChatTabName(
  tab: ChatTab | undefined,
  bot: Bot | null,
  stored: AgentSessionConversationName | null | undefined,
  shownName: string | null,
  t: Translate
): string | null {
  return tab &&
    isDesktopPermanentChatAwayFromHome(tab, bot) &&
    stored?.conversationName === BOT_HOME_NAME &&
    stored.conversationNameSource === 'user'
    ? t('bots.items.chatFallback', 'Chat')
    : shownName
}
