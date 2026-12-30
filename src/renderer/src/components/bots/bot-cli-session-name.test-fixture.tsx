import { render } from '@testing-library/react'
import { useAppStore } from '@/store'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { BotChatTreeGroup } from './BotChatTreeGroup'
import { BotSidebarChats } from './BotSidebarChats'
import TabBar from '../tab-bar/TabBar'
import {
  cliHomeTabsWrapper,
  type CliTreeFixture,
  WORKSPACE,
  GROUP
} from './bot-cli-home-tabs.test-fixture'

export async function addNamedCli(fixture: CliTreeFixture, title: string) {
  const cli = await fixture.launch()
  const pane = parsePaneKey(cli.paneKey)
  if (!pane) {
    throw new Error('Real CLI launch returned no pane address')
  }
  const terminal: TerminalTab = {
    id: pane.tabId,
    ptyId: cli.ptyId,
    worktreeId: WORKSPACE,
    title,
    customTitle: null,
    color: null,
    sortOrder: 2,
    createdAt: 3,
    launchAgent: 'claude'
  }
  const unified: Tab = {
    id: `unified-${pane.tabId}`,
    entityId: pane.tabId,
    groupId: GROUP,
    worktreeId: WORKSPACE,
    executionHostId: 'local',
    contentType: 'terminal',
    label: title,
    customLabel: null,
    color: null,
    sortOrder: 2,
    createdAt: 3
  }
  const state = useAppStore.getState()
  useAppStore.setState({
    tabsByWorktree: { [WORKSPACE]: [...(state.tabsByWorktree[WORKSPACE] ?? []), terminal] },
    unifiedTabsByWorktree: {
      [WORKSPACE]: [...(state.unifiedTabsByWorktree[WORKSPACE] ?? []), unified]
    }
  })
  return { cli, terminal, unified }
}

export function renderCliNames(
  fixture: CliTreeFixture,
  chat: BotChatTreeChat,
  terminal: TerminalTab
) {
  const view = render(
    <>
      <section data-name-surface="panel">
        <BotChatTreeGroup
          bot={fixture.bot}
          chat={chat}
          unfolded={false}
          onFold={() => {}}
          loadMore={() => {}}
        />
      </section>
      <section data-name-surface="sidebar">
        <BotSidebarChats
          bot={fixture.bot}
          tree={{
            chats: [chat],
            workspaceChats: {},
            state: 'ready',
            landed: true,
            refreshFailed: false,
            changeUnread: false,
            loadMore: () => {},
            retry: () => {}
          }}
          workspaces={[]}
          allWorkspaces={[]}
          lineageChildrenByParentIdentity={new Map()}
          activeLine={undefined}
          steps={{}}
          onStep={() => {}}
          showOlder
          onToggleOlder={() => {}}
          onOpen={() => {}}
        />
      </section>
      <TabBar
        tabs={[terminal]}
        tabBarOrder={[terminal.id]}
        activeTabId={terminal.id}
        activeTabType="terminal"
        worktreeId={WORKSPACE}
        groupId={GROUP}
        expandedPaneByTabId={{}}
        showAgentLaunchItems={false}
        onActivate={() => {}}
        onClose={() => {}}
        onCloseOthers={() => {}}
        onCloseToRight={() => {}}
        onCloseToLeft={() => {}}
        onNewTerminalTab={() => {}}
        onNewBrowserTab={() => {}}
        onSetCustomTitle={() => {}}
        onSetTabColor={() => {}}
        onTogglePaneExpand={() => {}}
      />
    </>,
    { wrapper: cliHomeTabsWrapper }
  )
  return {
    ...view,
    names: () => ({
      panel: view.container
        .querySelector('[data-name-surface="panel"] button[aria-label]')
        ?.getAttribute('aria-label'),
      sidebar: view.container.querySelector('[data-bot-sidebar-chat]')?.getAttribute('aria-label'),
      tab: view.container.querySelector('[data-tab-title]')?.getAttribute('data-tab-title')
    })
  }
}
