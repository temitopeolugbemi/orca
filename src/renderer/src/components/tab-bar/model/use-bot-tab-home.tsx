import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHomeRuleApplies } from '@/lib/bot-host-status'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { isBotSideChatTab } from '../../../../../shared/bots/bot-home-tab'
import {
  botHomeOfSession,
  botSharePersonName,
  isOwnBotHome
} from '../../../../../shared/bots/bot-home-of'
import { useBotForChatTab } from '../../bots/bot-workspace'
import { isDesktopPermanentChatAwayFromHome } from '../../bots/bot-chat-tab-name'
import { isDesktopBotHomeTab, readDesktopHomeTabAddress } from '../../bots/bot-home-tab-address'
import { useBotCliHomePaneKey } from '../../bots/use-bot-cli-home-pane-key'
import { BotAvatar } from '../../bots/BotAvatar'
import { tabBarHomeCandidate } from './pinned-home-tab'
import type { TabBarItem } from './tab-bar-item-model'

export function useBotTabHome(item: TabBarItem, worktreeId: string) {
  const t = useTranslate()
  const bot = useBotForChatTab(
    worktreeId,
    item.type === 'agent-session'
      ? item.data.executionHostId
      : item.type === 'terminal'
        ? item.executionHostId
        : undefined
  )
  // `bot` is the tab's own host's, or for a tab saved without a host the local bot once this app's
  // records own the workspace; the session then names its Home, as the close command tests it.
  const cliHomePaneKey = useBotCliHomePaneKey(bot)
  const homeCandidate = tabBarHomeCandidate(item)
  const isHome = homeCandidate !== null && isDesktopBotHomeTab(homeCandidate, bot, cliHomePaneKey)
  const isBotChat = item.type === 'agent-session' && isHome
  const homeRule = useBotHomeRuleApplies(bot)
  const homeAddress = readDesktopHomeTabAddress(bot, worktreeId)
  const ownHome =
    item.type === 'agent-session' &&
    (homeAddress === undefined ? isOwnBotHome(bot, item.data.entityId) : isBotChat)
  const teammateOf =
    item.type === 'agent-session' && bot && !ownHome
      ? botHomeOfSession(bot, item.data.entityId)
      : null
  const teammateName =
    bot && teammateOf && teammateOf !== 'owner'
      ? botSharePersonName(bot, teammateOf.accountId)
      : null
  const sharedHost = useSharedBotHostOf(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  const ruledHome = useAppStore((state) => state.workspaceSessionReady && homeRule && isHome)
  const ruledSideChat = useAppStore(
    (state) =>
      homeRule &&
      item.type === 'agent-session' &&
      isBotSideChatTab(item.data, bot, hostlessChatsAreLocal(state, worktreeId), homeAddress)
  )
  const identityDetail =
    item.type === 'terminal'
      ? isHome
        ? t(
            'bots.tabs.cliHomeDetail',
            "Home: the bot's CLI session. Its automations and requests land here."
          )
        : undefined
      : isBotChat
        ? sharedHost !== null || bot?.shareViewer
          ? t(
              'bots.tabs.teammateHomeDetail',
              'Home: your main chat with this agent. Your requests and its replies to you land here.'
            )
          : t(
              'bots.tabs.homeDetail',
              "Home: the bot's main chat. Its memory, automations and requests from others land here."
            )
        : item.type === 'agent-session' && isDesktopPermanentChatAwayFromHome(item.data, bot)
          ? t(
              'bots.tabs.chatAwayFromHomeDetail',
              "Chat: the bot's main chat. Home is another session."
            )
          : teammateName !== null
            ? t('bots.tabs.personHomeDetail', '{{name}}’s Home: their main chat with this agent.', {
                name: teammateName
              })
            : bot
              ? t('bots.tabs.sideDetail', 'Side chat: a separate topic with this bot.')
              : undefined
  return {
    bot,
    isHome,
    isBotChat,
    ownHome,
    ruledHome,
    ruledSideChat,
    identityDetail,
    identityIcon:
      bot && (item.type === 'agent-session' || isHome) ? (
        <BotAvatar bot={bot} className="size-3 rounded-[3px] text-3xs" />
      ) : undefined
  }
}
