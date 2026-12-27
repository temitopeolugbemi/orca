import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { desktopBotHome } from '@/components/bots/desktop-bot-home'
import { openBotCliSession } from '@/components/bots/bot-cli-session-open'
import { openBotChatTab } from '@/components/bots/bot-session-open'
import { appendNativeChatDraftCache } from '@/components/native-chat/drafts/native-chat-draft-views'
import { requestNativeChatComposerFocus } from '../components/native-chat/composer/focus/native-chat-composer-focus-intent'
import { structuredAgentSessionDraftScopeKey } from '../components/native-chat/drafts/native-chat-draft-scope'
import { openBotChat, openBotHome } from './bot-catalog'
import { readHostBots } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'
import { botHostTarget, type BotRef } from './bot-hosts'
import { isSharedBotPlaceholder } from './shared-bot-placeholder'
import { rememberSharedBotOpen, type BotHomeOpenOptions } from './shared-bot-pending-open'
import { cancelPendingBotThreadOpen } from './agent-session/open/bot-thread-open-lifecycle'
import { revealSharedBotChat } from './agent-session/open/shared-bot-chat-open'
import {
  activateStructuredAgentSessionById,
  activateStructuredAgentSessionTabOnOwner
} from './agent-session/structured-agent-session-tab-activation'

/**
 * The bot's page on its Home tab, whatever tab was last open there. False when its home can't open yet.
 * `draft` is added to Home's unsent message, never sent, and its composer takes focus.
 */
export async function openBotHomeTab(bot: Bot, options?: BotHomeOpenOptions): Promise<boolean> {
  // A shared agent its host hasn't listed yet has no home to open: it opens once listed.
  if (isSharedBotPlaceholder(bot)) {
    return rememberSharedBotOpen(bot, (listed, current) =>
      openBotHomeTab(listed, { ...options, current })
    )
  }
  cancelPendingBotThreadOpen()
  const home = desktopBotHome(bot)
  if (!options?.draft && home?.kind === 'cli') {
    return openBotCliSession(bot, home.sessionId, options)
  }
  if (home?.kind === 'chat' && home.sessionId !== bot.chatSessionId) {
    if (options?.current?.() === false || !(await openBotChatTab(bot, home.sessionId))) {
      return false
    }
    if (options?.current?.() === false) {
      return false
    }
    if (options?.draft) {
      placeHomeChatDraft(home.sessionId, options.draft)
    }
    return true
  }
  // Home exists before the page opens, so the page lands on it rather than on a new terminal. The
  // host decides whose: a shared agent's opens this account's own Home there.
  const chatSessionId = await openBotChat(bot, options?.rpc).catch((error: unknown) => {
    if (options?.rpc) {
      throw error
    }
    console.error('Failed to open the bot chat:', error)
    return null
  })
  // The home must be in the catalog before it can open.
  await useAppStore.getState().fetchFolderWorkspaces({
    runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(bot.hostId))
  })
  if (options?.current?.() === false || !openBotHome(bot)) {
    return false
  }
  if (chatSessionId) {
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    // An open Home switches here; one not in this window yet opens when the host's activation
    // arrives, which a shared agent's host sends to this window alone.
    if (
      !revealSharedBotChat(bot, worktreeId, chatSessionId) &&
      !activateStructuredAgentSessionById({ worktreeId, sessionId: chatSessionId })
    ) {
      activateStructuredAgentSessionTabOnOwner(worktreeId, chatSessionId)
    }
    if (options?.draft) {
      placeHomeChatDraft(chatSessionId, options.draft)
      if (home?.kind === 'cli') {
        toast.info(
          translate('bots.home.draftInChat', 'Draft opened in Chat because Home is a CLI session.')
        )
      }
    }
  }
  return true
}

function placeHomeChatDraft(chatSessionId: string, draft: string): void {
  appendNativeChatDraftCache(structuredAgentSessionDraftScopeKey(chatSessionId), draft)
  // The draft lands once, here: the cache reaches a mounted composer and seeds one that mounts
  // later. The focus request after the activation only puts the caret after it, adding nothing.
  requestNativeChatComposerFocus(structuredAgentSessionTabId(chatSessionId), {
    revealDraft: true
  })
}

/** Reads the host's list first when nothing has loaded it yet. False for no such bot. */
export async function openBotHomeTabById(ref: BotRef): Promise<boolean> {
  const find = (): Bot | undefined => readHostBots(ref.hostId).find((bot) => bot.id === ref.id)
  if (!find()) {
    await refreshBotHost(ref.hostId)
  }
  const bot = find()
  return bot ? openBotHomeTab(bot) : false
}
