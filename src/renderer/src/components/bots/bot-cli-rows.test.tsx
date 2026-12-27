// oxlint-disable-next-line typescript/triple-slash-reference -- The real host fixture needs its build globals in this renderer integration test.
/// <reference path="../../../../types/build-constants.d.ts" />
// @vitest-environment happy-dom
// @orca-isolated-worker -- Renderer rows consume the real owner RPC tree and session store.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { useAppStore } from '@/store'
import { botCliChatTreeFixture, CHAT } from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import { recordBotCliPtyExit } from '../../../../main/bots/bot-cli-session-status'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { BotChatTreeGroup } from './BotChatTreeGroup'
import { BotSidebarChats } from './BotSidebarChats'
import { openWorkspaceChatRow } from './bot-session-open'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import type { TerminalPaneRevealTarget } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import type * as WorkspaceTarget from './workspace-agent-target'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'

const boundary = vi.hoisted(() => ({
  reveal: vi.fn<(target: TerminalPaneRevealTarget) => boolean>(() => true),
  homeChat: vi.fn()
}))
vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({
  revealTerminalPane: boundary.reveal
}))
vi.mock('./workspace-agent-target', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspaceTarget>()),
  openWorkspaceHomeChatRow: boundary.homeChat
}))
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
beforeEach(async () => {
  vi.clearAllMocks()
  fixture = await botCliChatTreeFixture()
  useAppStore.setState(useAppStore.getInitialState(), true)
})
afterEach(async () => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  await fixture?.close()
})

function wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <TranslationScopeProvider>
      <ConfirmationDialogProvider>
        <TooltipProvider>{children}</TooltipProvider>
      </ConfirmationDialogProvider>
    </TranslationScopeProvider>
  )
}

function panel(chat: BotChatTreeChat): void {
  render(
    <BotChatTreeGroup
      bot={fixture.bot}
      chat={chat}
      unfolded={false}
      onFold={() => {}}
      loadMore={() => {}}
    />,
    { wrapper }
  )
}

async function row(sessionId: string): Promise<BotChatTreeChat> {
  const chat = (await fixture.tree()).chats.find((entry) => entry.chatId === sessionId)
  if (!chat) {
    throw new Error('Session is missing from the real owner tree')
  }
  return chat
}

function sidebar(tree: Awaited<ReturnType<typeof fixture.tree>>): void {
  render(
    <BotSidebarChats
      bot={fixture.bot}
      tree={{
        ...tree,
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
    />,
    { wrapper }
  )
}

async function titledCli(title: string, customTitle: string | null = null) {
  const cli = await fixture.launch()
  const pane = parsePaneKey(cli.paneKey)
  if (!pane) {
    throw new Error('CLI session has no terminal address')
  }
  const tab: TerminalTab = {
    id: pane.tabId,
    ptyId: cli.ptyId,
    worktreeId: 'folder:w1',
    title,
    customTitle,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    launchAgent: 'claude'
  }
  const tabs = useAppStore.getState().tabsByWorktree['folder:w1'] ?? []
  useAppStore.setState({ tabsByWorktree: { 'folder:w1': [...tabs, tab] } })
  return { cli, tab }
}

it('shows two live CLI terminal titles in Chats and follows live title changes', async () => {
  const first = await titledCli('✳ Release notes')
  const second = await titledCli('Provider title', 'Review queue')
  panel(await row(first.cli.sessionId))
  panel(await row(second.cli.sessionId))
  expect(
    screen.queryByRole('button', { name: 'Release notes · CLI session · Live' })
  ).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Review queue · CLI session · Live' })).not.toBeNull()
  await act(async () => {
    getAppLiveTabTitleStore()?.applyUpdates({ terminalTitles: [[first.tab.id, '✳ Final review']] })
  })
  expect(screen.queryByRole('button', { name: 'Final review · CLI session · Live' })).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Release notes · CLI session · Live' })).toBeNull()
})

it('shows two distinct live CLI terminal titles in the sidebar', async () => {
  await titledCli('✳ Release notes')
  await titledCli('Provider title', 'Review queue')
  sidebar(await fixture.tree())
  expect(
    screen.queryByRole('button', { name: 'Release notes · CLI session · Live' })
  ).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Review queue · CLI session · Live' })).not.toBeNull()
})

it('keeps CLI Home and ended labels and falls back when a live terminal tab is absent', async () => {
  const ended = await titledCli('Old terminal title')
  await settled(recordBotCliPtyExit(ended.cli.ptyId, true))
  const absent = await fixture.launch()
  const home = await titledCli('Current terminal title')
  await fixture.home('cli', home.cli.sessionId)
  panel(await row(ended.cli.sessionId))
  panel(await row(absent.sessionId))
  panel(await row(home.cli.sessionId))
  expect(screen.queryByRole('button', { name: 'CLI session · Ended' })).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'CLI session · Live' })).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Home · CLI Home · Live' })).not.toBeNull()
  expect(screen.queryByText('Old terminal title')).toBeNull()
  expect(screen.queryByText('Current terminal title')).toBeNull()
  cleanup()
  sidebar(await fixture.tree())
  expect(screen.queryByRole('button', { name: 'CLI session · Ended' })).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'CLI session · Live' })).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Home · CLI Home · Live' })).not.toBeNull()
  expect(screen.queryByText('Old terminal title')).toBeNull()
  expect(screen.queryByText('Current terminal title')).toBeNull()
})

it('opens a live CLI Home from the Chats tab at its persisted terminal address', async () => {
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  panel(await row(cli.sessionId))
  expect(screen.queryByRole('button', { name: 'Home · CLI Home · Live' })).not.toBeNull()
  const button = screen.getByRole('button', { name: 'Home · CLI Home · Live' })
  expect(button.parentElement?.querySelector('svg.lucide-terminal')).not.toBeNull()
  expect(screen.getByText('Live')).toBeTruthy()
  fireEvent.click(button)
  const pane = parsePaneKey(cli.paneKey)
  expect(boundary.reveal.mock.calls).toEqual([
    [
      {
        worktreeId: 'folder:w1',
        tabId: pane?.tabId,
        leafId: pane?.leafId,
        executionHostId: 'local'
      }
    ]
  ])
  expect(boundary.homeChat).not.toHaveBeenCalled()
})

it('shows an ended CLI row tooltip without opening history or offering a menu', async () => {
  const cli = await fixture.launch()
  await settled(recordBotCliPtyExit(cli.ptyId, true))
  panel(await row(cli.sessionId))
  fireEvent.click(screen.getByRole('button', { name: 'CLI session · Ended' }))
  expect(screen.getByRole('tooltip').textContent).toBe('This CLI session has ended.')
  expect(screen.queryByRole('button', { name: 'Chat actions' })).toBeNull()
  expect(boundary.reveal).not.toHaveBeenCalled()
  expect(boundary.homeChat).not.toHaveBeenCalled()
})

it('renders and opens CLI Home and side sessions in the sidebar while ended rows stay inert', async () => {
  const ended = await fixture.launch()
  await settled(recordBotCliPtyExit(ended.ptyId, true))
  const side = await fixture.launch()
  const home = await fixture.launch()
  await fixture.home('cli', home.sessionId)
  const tree = await fixture.tree()
  render(
    <BotSidebarChats
      bot={fixture.bot}
      tree={{
        ...tree,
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
    />,
    { wrapper }
  )
  expect(screen.queryByRole('button', { name: 'CLI session · Live' })).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'CLI session · Ended' })).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Home · CLI Home · Live' }))
  fireEvent.click(screen.getByRole('button', { name: 'CLI session · Live' }))
  fireEvent.click(screen.getByRole('button', { name: 'CLI session · Ended' }))
  expect(boundary.reveal.mock.calls.map((call) => call[0])).toEqual(
    [home, side].map((cli) => ({
      worktreeId: 'folder:w1',
      tabId: parsePaneKey(cli.paneKey)?.tabId,
      leafId: parsePaneKey(cli.paneKey)?.leafId,
      executionHostId: 'local'
    }))
  )
  expect(screen.getByRole('tooltip').textContent).toBe('This CLI session has ended.')
  expect(screen.queryByText('Home Chat')).toBeNull()
})

it('keeps a Chat Home row on the Chat open path', async () => {
  const chat = await row(CHAT)
  openWorkspaceChatRow(fixture.bot, chat)
  expect(boundary.homeChat).toHaveBeenCalledWith(fixture.bot, CHAT, 'folder:w1')
  expect(boundary.reveal).not.toHaveBeenCalled()
})
