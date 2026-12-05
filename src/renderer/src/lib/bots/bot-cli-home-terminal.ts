import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '../../../../shared/bot-types'
import { botCliHomePermission, opensBotCliHome } from '../../../../shared/bots/bot-cli-home'
import { botLaunchSeedOptions } from '../../../../shared/bots/bot-launch'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { LaunchSource } from '../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { firstLayoutLeafId } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import type { AgentTabLaunchOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { runBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import {
  withBotThreadOpenNavigation,
  type BotThreadNavigate
} from '@/lib/agent-session/open/bot-thread-open-navigation'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { activateTabAndFocusPane } from '@/lib/workspace/tabs/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/workspace/tabs/terminal-tab-owner-activation'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { openBotHome } from '../bot-catalog'
import { readHostBots } from '../bot-catalog-snapshot'
import { botHostTarget, botRefKey } from '../bot-hosts'
import {
  hasBotCliHomeSession,
  liveBotCliHomeSession,
  rememberBotCliHomeSession,
  type BotCliHomeTerminal
} from './bot-cli-home-session'

// Renderer-local: simultaneous opens in other windows or paired desktops can launch twice.
// Reloading loses the reuse records, so the next open launches a new terminal.
const opening = new Map<
  string,
  {
    done: Promise<BotCliHomeTerminal | null>
    intent: { current: () => boolean; signal?: AbortSignal }
  }
>()

export function openBotCliHome(
  bot: Bot,
  launchSource: LaunchSource,
  current: () => boolean = () => true
): Promise<BotCliHomeTerminal | null> {
  const key = botRefKey(bot)
  const pending = opening.get(key)
  if (pending && !pending.intent.signal?.aborted) {
    pending.intent.current = current
    return pending.done
  }
  const intent: { current: () => boolean; signal?: AbortSignal } = { current }
  let terminal: BotCliHomeTerminal | null = null
  const done = runBotThreadOpen(`cli-home:${key}`, async (signal) => {
    intent.signal = signal
    await withBotThreadOpenNavigation(signal, async (navigate) => {
      await pending?.done
      if (signal.aborted || !intent.current()) {
        return
      }
      terminal = await showBotCliHome(bot, launchSource, signal, navigate, () => intent.current())
    })
  })
    .then(() => terminal)
    .catch((error: unknown) => {
      console.error('Failed to open the bot terminal:', error)
      return null
    })
    .finally(() => {
      if (opening.get(key)?.intent === intent) {
        opening.delete(key)
      }
    })
  opening.set(key, { done, intent })
  return done
}

async function showBotCliHome(
  ref: Bot,
  launchSource: LaunchSource,
  signal: AbortSignal,
  navigate: BotThreadNavigate,
  current: () => boolean
): Promise<BotCliHomeTerminal | null> {
  const readBot = (): Bot | undefined => readHostBots(ref.hostId).find((bot) => bot.id === ref.id)
  let bot = readBot()
  if (!bot || !opensBotCliHome(bot) || signal.aborted || !current()) {
    return null
  }
  if (!navigate(() => openBotHome(bot!))) {
    await useAppStore.getState().fetchFolderWorkspaces({
      runtimeEnvironmentId: runtimeTargetEnvironmentId(botHostTarget(bot.hostId))
    })
    bot = readBot()
    if (!bot || !opensBotCliHome(bot) || signal.aborted || !current()) {
      return null
    }
    if (!navigate(() => openBotHome(bot!))) {
      return null
    }
  }
  const selected = bot
  const permission = botCliHomePermission(selected)
  if (permission === null) {
    return null
  }
  const worktreeId = folderWorkspaceKey(selected.folderWorkspaceId)
  const state = useAppStore.getState()
  const cwd = state.getKnownWorktreeById(worktreeId, selected.hostId)?.path
  if (!cwd) {
    return null
  }
  const isCancelled = (): boolean => {
    const latest = readBot()
    return (
      signal.aborted ||
      !current() ||
      !latest ||
      !opensBotCliHome(latest) ||
      latest.agent !== selected.agent ||
      latest.folderWorkspaceId !== selected.folderWorkspaceId ||
      botCliHomePermission(latest) !== permission ||
      JSON.stringify(latest.launch) !== JSON.stringify(selected.launch)
    )
  }
  let terminal = liveBotCliHomeSession(selected, permission)
  if (!terminal) {
    if (hasBotCliHomeSession(selected, permission)) {
      return null
    }
    const tabId = await launchedTabId(
      navigate(() =>
        launchAgentInNewTabWithOutcome({
          requestId: createNonSecureContextUuid(),
          requestedSurface: 'terminal',
          selectedExecutionHostId: selected.hostId,
          workspaceExecutionHostId: selected.hostId,
          agent: selected.agent,
          worktreeId,
          initialCwd: cwd,
          // Configured Arguments can contain permission flags that outrank the bot's choice.
          agentArgs: null,
          sessionOptions: {
            ...Object.fromEntries(
              Object.entries(botLaunchSeedOptions(selected.launch) ?? {}).filter(
                ([, value]) => /^[A-Za-z0-9]/.test(value) && !/[^A-Za-z0-9._:/@+[\]-]/.test(value)
              )
            ),
            [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permission
          },
          activate: false,
          beforeSurfaceOpen: () => !isCancelled(),
          launchSource
        })
      )
    )
    if (!tabId) {
      return null
    }
    const layout = useAppStore.getState().terminalLayoutsByTabId[tabId]
    const leafId = firstLayoutLeafId(layout?.root ?? null)
    rememberBotCliHomeSession(selected, { tabId, ...(leafId ? { leafId } : {}) }, permission)
    if (!leafId) {
      return null
    }
    terminal = { tabId, leafId }
  }
  if (isCancelled()) {
    return null
  }
  const { tabId, leafId } = terminal
  navigate(() => {
    useAppStore.getState().setTabViewMode(tabId, 'terminal')
    activateTabAndFocusPane(tabId, leafId)
    activateTerminalTabOnOwner(worktreeId, tabId, leafId)
  })
  focusTerminalTabSurface(tabId, leafId, {
    shouldFocus: () => {
      const now = useAppStore.getState()
      return (
        !isCancelled() &&
        now.activeView === 'terminal' &&
        now.activeWorktreeId === worktreeId &&
        now.activeTabIdByWorktree[worktreeId] === tabId
      )
    }
  })
  return terminal
}

async function launchedTabId(outcome: AgentTabLaunchOutcome): Promise<string | null> {
  if (!outcome || 'refused' in outcome) {
    return null
  }
  if (outcome.surface.kind === 'local-terminal') {
    return outcome.surface.tabId
  }
  // Clicking away leaves paired-host creation running and skips focus; if no tab id returns,
  // the terminal cannot be remembered, so the next open may start another.
  const completion = await outcome.terminalCompletion
  return completion?.outcome.status === 'created' ? (completion.tabId ?? null) : null
}
