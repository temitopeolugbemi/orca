import { DndContext } from '@dnd-kit/core'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import {
  CHAT,
  type botCliChatTreeFixture
} from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { buildOrderedTabItems } from '../tab-bar/model/tab-bar-item-model'
import { chatTreeRead } from './bot-chat-tree-read'

export const WORKSPACE = 'folder:w1'
export const GROUP = 'owner-tabs'
export type CliTreeFixture = Awaited<ReturnType<typeof botCliChatTreeFixture>>

export function cliHomeTabsWrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <TranslationScopeProvider>
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <DndContext>{children}</DndContext>
        </TooltipProvider>
      </ConfirmationDialogProvider>
    </TranslationScopeProvider>
  )
}

export async function seedCliHomeTabs(fixture: CliTreeFixture) {
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  const pane = parsePaneKey(cli.paneKey)
  if (!pane) {
    throw new Error('Real CLI launch returned no pane address')
  }
  const chat: Tab & { contentType: 'agent-session' } = {
    id: `structured-agent-session-${CHAT}`,
    entityId: CHAT,
    groupId: GROUP,
    worktreeId: WORKSPACE,
    executionHostId: 'local',
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'Permanent Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    isPinned: true
  }
  const terminal: TerminalTab = {
    id: pane.tabId,
    ptyId: cli.ptyId,
    worktreeId: WORKSPACE,
    title: 'CLI session',
    customTitle: 'A custom terminal name',
    color: null,
    sortOrder: 1,
    createdAt: 2,
    launchAgent: 'claude'
  }
  const unified: Tab = {
    id: `unified-${pane.tabId}`,
    entityId: pane.tabId,
    groupId: GROUP,
    worktreeId: WORKSPACE,
    executionHostId: 'local',
    contentType: 'terminal',
    label: terminal.title,
    customLabel: null,
    color: null,
    sortOrder: 1,
    createdAt: 2
  }
  useAppStore.setState({
    workspaceSessionReady: true,
    settings: createGlobalSettingsFixture({ botsEnabled: true }),
    unifiedTabsByWorktree: { [WORKSPACE]: [chat, unified] },
    tabsByWorktree: { [WORKSPACE]: [terminal] },
    groupsByWorktree: {
      [WORKSPACE]: [
        { id: GROUP, worktreeId: WORKSPACE, activeTabId: chat.id, tabOrder: [chat.id, unified.id] }
      ]
    },
    activeWorktreeId: WORKSPACE,
    activeGroupIdByWorktree: { [WORKSPACE]: GROUP },
    activeTabIdByWorktree: { [WORKSPACE]: chat.id },
    activeTabTypeByWorktree: { [WORKSPACE]: 'agent-session' }
  })
  publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false })
  const stop = chatTreeRead.subscribe(fixture.bot, () => {})
  await settled(chatTreeRead.requestMore(fixture.bot))
  const items = () => {
    const state = useAppStore.getState()
    const tabs = state.unifiedTabsByWorktree[WORKSPACE] ?? []
    return buildOrderedTabItems({
      tabBarOrder: [chat.id, terminal.id],
      terminalIds: [terminal.id],
      editorFileIds: [],
      browserTabIds: [],
      simulatorTabIds: [],
      agentSessionTabIds: [chat.id],
      terminalMap: new Map([[terminal.id, terminal]]),
      editorMap: new Map(),
      browserMap: new Map(),
      agentSessionMap: new Map([[chat.id, chat]]),
      unifiedTabByVisibleId: new Map(
        tabs.flatMap((tab) => [
          [tab.id, tab],
          [tab.entityId, tab]
        ])
      )
    })
  }
  return { cli, pane, chat, terminal, unified, items, stop }
}
