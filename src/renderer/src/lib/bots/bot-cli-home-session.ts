import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { AgentPermissionChoice } from '../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { resolveSignalAgentForLaunchOwner } from '../../../../shared/agent-status/identity/tab-agent-from-signals'
import { agentTypeToIconAgent } from '../../../../shared/agent-status/presentation/agent-type-icon-agent'
import type { Bot } from '../../../../shared/bot-types'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  firstLayoutLeafId,
  layoutContainsLeafId
} from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botRefKey } from '../bot-hosts'

export type BotCliHomeTerminal = { tabId: string; leafId: string }

type BotCliHomeSession = {
  tabId: string
  leafId?: string
  hydrated: boolean
  agent: Bot['agent']
  permission: AgentPermissionChoice
  worktreeId: string
  generation: number | undefined
  ptyId: string | undefined
  providerSessionId: string | undefined
  unsubscribe: () => void
}

const launched = new Map<string, BotCliHomeSession>()

function observeSession(state: AppState, session: BotCliHomeSession): boolean {
  const { tabId } = session
  const tab = state.tabsByWorktree[session.worktreeId]?.find((entry) => entry.id === tabId)
  const layout = state.terminalLayoutsByTabId[tabId]
  const leafId = session.leafId ?? firstLayoutLeafId(layout?.root ?? null)
  if (!tab || !leafId || !layoutContainsLeafId(layout?.root ?? null, leafId)) {
    return !session.hydrated
  }
  const paneKey = makePaneKey(tabId, leafId)
  const foreground = state.paneForegroundAgentByPaneKey[paneKey]
  const status = state.agentStatusByPaneKey.get(paneKey)
  const ptyId = layout?.ptyIdsByLeafId?.[leafId]
  if (
    tab.launchAgent !== session.agent ||
    (session.hydrated && tab.generation !== session.generation) ||
    (session.ptyId !== undefined && ptyId !== session.ptyId) ||
    (foreground?.shellForeground && !state.pendingStartupByTabId[tabId]) ||
    status?.launchAttested === false ||
    (session.providerSessionId !== undefined &&
      status?.providerSession?.id !== session.providerSessionId)
  ) {
    return false
  }
  session.leafId = leafId
  session.hydrated = true
  session.generation = tab.generation
  session.ptyId = ptyId
  session.providerSessionId = status?.providerSession?.id
  return true
}

export function rememberBotCliHomeSession(
  bot: Bot,
  terminal: { tabId: string; leafId?: string },
  permission: AgentPermissionChoice
): void {
  const key = botRefKey(bot)
  launched.get(key)?.unsubscribe()
  launched.delete(key)
  const state = useAppStore.getState()
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const session: BotCliHomeSession = {
    ...terminal,
    hydrated: false,
    agent: bot.agent,
    permission,
    worktreeId,
    generation: state.tabsByWorktree[worktreeId]?.find((tab) => tab.id === terminal.tabId)
      ?.generation,
    ptyId: undefined,
    providerSessionId: undefined,
    unsubscribe: () => undefined
  }
  if (!observeSession(state, session)) {
    return
  }
  launched.set(key, session)
  session.unsubscribe = useAppStore.subscribe((next, previous) => {
    if (
      next.tabsByWorktree === previous.tabsByWorktree &&
      next.terminalLayoutsByTabId === previous.terminalLayoutsByTabId &&
      next.paneForegroundAgentByPaneKey === previous.paneForegroundAgentByPaneKey &&
      next.agentStatusByPaneKey === previous.agentStatusByPaneKey &&
      next.pendingStartupByTabId === previous.pendingStartupByTabId
    ) {
      return
    }
    // A later process in the same shell cannot inherit this launch's permission receipt.
    if (!observeSession(next, session)) {
      session.unsubscribe()
      launched.delete(key)
    }
  })
}

export function liveBotCliHomeSession(
  bot: Bot,
  permission: AgentPermissionChoice
): BotCliHomeTerminal | null {
  const session = launched.get(botRefKey(bot))
  const state = useAppStore.getState()
  if (
    !session ||
    session.agent !== bot.agent ||
    session.permission !== permission ||
    session.worktreeId !== folderWorkspaceKey(bot.folderWorkspaceId) ||
    !observeSession(state, session) ||
    !session.hydrated ||
    !session.leafId ||
    !session.ptyId ||
    !state.ptyIdsByTabId[session.tabId]?.includes(session.ptyId)
  ) {
    return null
  }
  const paneKey = makePaneKey(session.tabId, session.leafId)
  const status = state.agentStatusByPaneKey.get(paneKey)
  const foreground = state.paneForegroundAgentByPaneKey[paneKey]
  const hookAgent =
    status &&
    (status.state !== 'done' || status.launchAttested === true) &&
    !status.restoredUnconfirmed
      ? resolveSignalAgentForLaunchOwner(agentTypeToIconAgent(status.agentType), bot.agent, true)
      : null
  const processAgent =
    foreground?.agentEvidence === 'process-read' && !foreground.shellForeground
      ? resolveSignalAgentForLaunchOwner(foreground.agent, bot.agent, true)
      : null
  return (hookAgent ?? processAgent) === bot.agent
    ? { tabId: session.tabId, leafId: session.leafId }
    : null
}

export function hasBotCliHomeSession(bot: Bot, permission: AgentPermissionChoice): boolean {
  const session = launched.get(botRefKey(bot))
  return Boolean(
    session &&
    session.agent === bot.agent &&
    session.permission === permission &&
    session.worktreeId === folderWorkspaceKey(bot.folderWorkspaceId) &&
    observeSession(useAppStore.getState(), session)
  )
}
