import { useEffect, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { openBotChat } from '@/lib/bot-catalog'
import { useWorkspaceAgent } from './bot-workspace'
import { botErrorMessage } from './bot-presentation'
import { readAgentSessionErrorRefusal } from '../../../../shared/agent-session/failures/agent-session-write-failure'
import { useAppStore } from '@/store'
import { isHostedBotChatTab } from '../../../../shared/bots/bot-home-tab'
import { isDesktopBotHomeTab } from './bot-home-tab-address'
import { desktopBotHome } from './desktop-bot-home'
import { revealStructuredSession } from '@/lib/agent-session/open/structured-session-restore'
import { botHostTarget } from '@/lib/bot-hosts'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { revealSharedBotChat } from '@/lib/agent-session/open/shared-bot-chat-open'
import { useBotHostDown } from '@/lib/bot-host-views'
import { hostlessChatsAreLocal } from '@/lib/workspace/ownership/recorded-workspace-owner'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  hasHostSessionMirrorHydrated,
  subscribeHostSessionMirrorHydration
} from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'

function useSharedBotEnvironmentId(hostId: ExecutionHostId | null): string | null {
  return useSharedBotHostOf(hostId ?? LOCAL_EXECUTION_HOST_ID)?.environmentId ?? null
}

/** True without a host to wait for; a host's tabs count once its first mirror landed. */
function useHostSessionMirrorHydrated(environmentId: string | null, workspaceId: string): boolean {
  return useSyncExternalStore(
    subscribeHostSessionMirrorHydration,
    () => !environmentId || hasHostSessionMirrorHydrated(environmentId, workspaceId)
  )
}

/** An agent's page always has its Home tab, this account's own on a shared agent; the runtime keeps the
 *  Chat or makes a new one, e.g. after an agent change. Viewing another person's workspace never opens a Home. */
export function BotHomeChat({ workspaceId }: { workspaceId: string }): null {
  const resolved = useWorkspaceAgent(workspaceId)
  const bot = resolved?.isOwnWorkspace ? resolved.agent : null
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const agent = bot?.agent ?? null
  // This computer's agent; another host's Home tab arrives from that host.
  const local = bot !== null && bot.hostId === LOCAL_EXECUTION_HOST_ID
  // A shared agent's Home is this window's own tab, kept in its saved session and its host's mirror.
  const sharedEnvironmentId = useSharedBotEnvironmentId(hostId)
  const mirrored = useHostSessionMirrorHydrated(sharedEnvironmentId, workspaceId)
  // A paired server's agent asks its host every time, which shows Home there without focus.
  const tracked = local || sharedEnvironmentId !== null
  const home = bot ? desktopBotHome(bot) : null
  const cliHome = home?.kind === 'cli'
  const sessionId = tracked && home?.kind === 'chat' ? home.sessionId : null
  const chatSessionId = bot?.chatSessionId ?? null
  const ready = useAppStore((state) => !tracked || (state.workspaceSessionReady && mirrored))
  const shown = useAppStore((state) => {
    if (!tracked) {
      return false
    }
    const hostlessAreLocal = hostlessChatsAreLocal(state, workspaceId)
    return (state.unifiedTabsByWorktree[workspaceId] ?? []).some(
      (tab) =>
        isHostedBotChatTab(tab, bot, hostlessAreLocal) &&
        isDesktopBotHomeTab(tab, bot) &&
        tab.agentSessionAgent === agent
    )
  })
  // Asked again once an away or connecting host is live.
  const down = useBotHostDown(hostId ?? LOCAL_EXECUTION_HOST_ID) !== null
  useEffect(() => {
    if (
      !botId ||
      !hostId ||
      !ready ||
      shown ||
      down ||
      cliHome ||
      isPersonWorkspaceKey(workspaceId)
    ) {
      return
    }
    // Left the page meanwhile: its tab must not pull the user back.
    let left = false
    const opened =
      local && sessionId && sessionId !== chatSessionId
        ? revealStructuredSession({
            worktreeId: workspaceId,
            sessionId,
            target: botHostTarget(hostId)
          }).then(() => sessionId)
        : openBotChat({ hostId, id: botId })
    opened
      .then((opened) => {
        // Added, never selected: opening the agent keeps the tab this window had open.
        if (!left) {
          revealSharedBotChat({ hostId }, workspaceId, opened, { activate: false })
        }
      })
      .catch((error: unknown) => {
        console.error('Failed to open the bot chat:', error)
        // A refused Home says why once per bot; a dropped call still retries quietly on the next change.
        if (readAgentSessionErrorRefusal(error)) {
          toast.error(botErrorMessage(error), { id: `bot-home-refused:${botId}` })
        }
      })
    return () => {
      left = true
    }
  }, [
    botId,
    hostId,
    agent,
    sessionId,
    chatSessionId,
    cliHome,
    local,
    ready,
    shown,
    down,
    workspaceId
  ])
  return null
}
