// @vitest-environment happy-dom
// @orca-isolated-worker -- Close consent uses real bot sessions and terminal retirement.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { botCliChatTreeFixture } from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import { closeTerminalTab } from '../terminal/tab-lifecycle/terminal-tab-actions'
import { requestActiveTerminalPaneClose } from '../terminal-pane/layout/close/request-active-terminal-pane-close'
import { useTerminalPaneCloseActions } from '../terminal-pane/layout/close/use-terminal-pane-close-actions'
import PinnedTabCloseDialogSurface from '../terminal-pane/layout/close/PinnedTabCloseDialogSurface'
import {
  seedCliHomeTabs,
  cliHomeTabsWrapper as wrapper,
  WORKSPACE
} from './bot-cli-home-tabs.test-fixture'
import {
  closeBindings,
  ClosePaneSurface,
  pressCloseShortcut
} from './bot-cli-home-close.test-fixture'
import type * as BotHosts from '@/lib/bot-hosts'

let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
let seeded: Awaited<ReturnType<typeof seedCliHomeTabs>>
let manager: PaneManager | undefined
const canvasContext = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'getContext')
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (_bot: unknown, method: string, params: Record<string, unknown>) =>
    fixture.call(method, params)
}))
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

beforeEach(async () => {
  // happy-dom has no canvas; only xterm's glyph measurement crosses this browser boundary.
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ measureText: () => ({ width: 10 }) })
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
  fixture = await botCliChatTreeFixture()
  seeded = await seedCliHomeTabs(fixture)
  useAppStore.getState().pinTab(seeded.unified.id)
})
afterEach(async () => {
  cleanup()
  useAppStore.getState().dismissPinnedTabClose()
  manager?.destroy()
  manager = undefined
  if (canvasContext) {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', canvasContext)
  }
  seeded?.stop()
  publishBots([], { threadReplies: false, webhooks: false })
  await fixture?.close()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function exists() {
  return (
    useAppStore
      .getState()
      .tabsByWorktree[WORKSPACE]?.some((tab) => tab.id === seeded.terminal.id) ?? false
  )
}
function split() {
  manager = new PaneManager(document.createElement('div'), {
    linkOpenHint: () => '',
    initialRenderingSuspended: true
  })
  const home = manager.createInitialPane({ focus: false, leafId: seeded.pane.leafId })
  const side = manager.splitPane(home.id, 'vertical', { activate: false })
  if (!side) {
    throw new Error('Could not split the real pane manager')
  }
  return { manager, home, side, bindings: closeBindings(manager, seeded.terminal.id) }
}
function consent() {
  expect(useAppStore.getState().pinnedTabCloseConfirm?.botCliHome).toBe(true)
  act(() => useAppStore.getState().confirmPinnedTabClose())
}

it('tab.close keeps CLI Home alive until consent and explains the return to Chat', async () => {
  render(<PinnedTabCloseDialogSurface />, { wrapper })
  const close = () =>
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: WORKSPACE, tabId: seeded.unified.id }
    })
  act(close)
  expect(exists()).toBe(true)
  expect(screen.queryByRole('heading', { name: 'Close CLI Home?' })).toBeTruthy()
  expect(
    screen.queryByText('Closing ends this CLI session. Home goes back to the Chat.')
  ).toBeTruthy()
  expect(screen.queryByRole('checkbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(exists()).toBe(true)
  expect(fixture.store.requireWritableRecord(seeded.cli.sessionId).cli?.endedAt).toBeNull()
  act(close)
  fireEvent.click(screen.getByRole('button', { name: 'Close CLI session' }))
  await settled(Promise.resolve())
  expect(exists()).toBe(false)
})

it('pinned close consent cannot bypass CLI Home wording when pin prompts are disabled', () => {
  useAppStore.setState((state) => ({
    settings: state.settings && { ...state.settings, confirmClosePinnedTab: false }
  }))
  closeTerminalTab(seeded.terminal.id, { reason: 'user', force: true })
  expect(exists()).toBe(true)
  consent()
  expect(exists()).toBe(false)
})

it('terminal.closePane asks before closing its active CLI Home split', async () => {
  const panes = split()
  const { result } = renderHook(() => useTerminalPaneCloseActions(panes.bindings), { wrapper })
  act(() => pressCloseShortcut(panes.bindings, result.current.handleRequestClosePane))
  expect(useAppStore.getState().pinnedTabCloseConfirm?.botCliHome).toBe(true)
  act(() => useAppStore.getState().dismissPinnedTabClose())
  act(() => requestActiveTerminalPaneClose(seeded.terminal.id))
  expect(panes.manager.getPanes()).toHaveLength(2)
  consent()
  await settled(Promise.resolve())
  expect(panes.manager.getPanes().map((pane) => pane.leafId)).toEqual([panes.side.leafId])
  expect(exists()).toBe(true)
})

it('pane X keeps the CLI Home split on cancel and removes only that leaf on consent', async () => {
  const panes = split()
  render(<ClosePaneSurface bindings={panes.bindings} />, { wrapper })
  fireEvent.click(screen.getAllByRole('button', { name: 'Close Pane' })[0]!)
  expect(panes.manager.getPanes()).toHaveLength(2)
  expect(useAppStore.getState().pinnedTabCloseConfirm?.botCliHome).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(panes.manager.getPanes()).toHaveLength(2)
  fireEvent.click(screen.getAllByRole('button', { name: 'Close Pane' })[0]!)
  consent()
  await settled(Promise.resolve())
  expect(panes.manager.getPanes().map((pane) => pane.leafId)).toEqual([panes.side.leafId])
})

it('Close Pane menu requires CLI Home consent before split retirement', async () => {
  const panes = split()
  render(<ClosePaneSurface bindings={panes.bindings} menu />, { wrapper })
  fireEvent.click(screen.getByRole('menuitem', { name: /^Close Pane/ }))
  expect(panes.manager.getPanes()).toHaveLength(2)
  consent()
  await settled(Promise.resolve())
  expect(panes.manager.getPanes().map((pane) => pane.leafId)).toEqual([panes.side.leafId])
})

it('split leaf close distinguishes a side pane from the CLI Home leaf', () => {
  const panes = split()
  const { result } = renderHook(() => useTerminalPaneCloseActions(panes.bindings), { wrapper })
  act(() => result.current.handleRequestClosePane(panes.side.id))
  expect(useAppStore.getState().pinnedTabCloseConfirm).toBeNull()
  expect(panes.manager.getPanes().map((pane) => pane.leafId)).toEqual([panes.home.leafId])
  act(() => result.current.handleRequestClosePane(panes.home.id))
  expect(exists()).toBe(true)
  consent()
  expect(exists()).toBe(false)
})

it('CLI Home consent cannot close a replaced terminal incarnation', () => {
  closeTerminalTab(seeded.terminal.id, { reason: 'user' })
  useAppStore.setState({ tabsByWorktree: { [WORKSPACE]: [{ ...seeded.terminal, generation: 1 }] } })
  consent()
  expect(exists()).toBe(true)
})

it('bulk and group closes preserve the pinned CLI Home without prompting', () => {
  for (const command of [{ bulk: true }, { skipEmptyCheck: true }]) {
    dispatchWorkspaceTabCommand({
      type: 'close',
      target: { kind: 'tab', worktreeId: WORKSPACE, tabId: seeded.unified.id },
      ...command
    })
    expect(exists()).toBe(true)
    expect(useAppStore.getState().pinnedTabCloseConfirm).toBeNull()
  }
})

it('forced Vault deletion and PTY exit retain their existing noninteractive close behavior', () => {
  closeTerminalTab(seeded.terminal.id, {
    reason: 'user',
    force: true,
    skipRunningProcessConfirm: true
  })
  expect(exists()).toBe(false)
  expect(useAppStore.getState().pinnedTabCloseConfirm).toBeNull()
  useAppStore.setState({
    tabsByWorktree: { [WORKSPACE]: [seeded.terminal] },
    unifiedTabsByWorktree: { [WORKSPACE]: [seeded.unified] }
  })
  closeTerminalTab(seeded.terminal.id, { reason: 'pty-exit' })
  expect(exists()).toBe(false)
  expect(useAppStore.getState().pinnedTabCloseConfirm).toBeNull()
})

it('Kill All keeps its existing external teardown without CLI Home consent', () => {
  closeTerminalTab(seeded.terminal.id, {
    reason: 'user',
    force: true,
    localPtyTeardownOwnedExternally: true
  })
  expect(exists()).toBe(false)
  expect(useAppStore.getState().pinnedTabCloseConfirm).toBeNull()
})
