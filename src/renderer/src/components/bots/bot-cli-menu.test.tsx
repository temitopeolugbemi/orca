// @vitest-environment happy-dom
// @orca-isolated-worker -- Menus use the real bot session store and owner RPC dispatcher.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { TranslationScopeProvider } from '@/i18n/translation-scope-provider'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import type { TerminalPaneRevealTarget } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { botCliChatTreeFixture, CHAT } from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { recordBotCliPtyExit } from '../../../../main/bots/bot-cli-session-status'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import { BotChatContextMenu, BotChatMoreButton } from './BotChatRowMenu'
import { BotNewChatMenuItems } from './BotNewChatMenuItems'
import { canLaunchBotCliSession, canMakeBotSessionHome } from './bot-session-menu-eligibility'
import { launchBotCliSession, makeBotSessionHome } from './bot-session-menu-actions'
import { buildBotNewChatSearchOptions } from './bot-new-chat-search-options'
import { findMatchingTabAgentLaunchOptions } from '../tab-bar/create-entry/tab-agent-launch-options'
import type * as BotHosts from '@/lib/bot-hosts'
import type * as BotRefresh from '@/lib/bot-host-refresh'

const boundary = vi.hoisted(() => ({
  reveal: vi.fn<(target: TerminalPaneRevealTarget) => boolean>(() => true),
  pending: new Set<Promise<unknown>>(),
  methods: new Array<string>(),
  failure: false
}))
let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (_bot: unknown, method: string, params: Record<string, unknown>) => {
    boundary.methods.push(method)
    const call = boundary.failure
      ? Promise.reject(new Error('Host unavailable'))
      : fixture.call(method, params)
    boundary.pending.add(call)
    return call
  }
}))
vi.mock('@/lib/bot-host-refresh', async (importOriginal) => ({
  ...(await importOriginal<typeof BotRefresh>()),
  refreshBotHost: async () => {}
}))
vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({
  revealTerminalPane: boundary.reveal
}))
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

beforeEach(async () => {
  vi.clearAllMocks()
  boundary.failure = false
  boundary.methods.length = 0
  boundary.pending.clear()
  boundary.reveal.mockReturnValue(true)
  fixture = await botCliChatTreeFixture()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.spyOn(toast, 'error').mockReturnValue(1)
})
afterEach(async () => {
  cleanup()
  await fixture?.close()
  useAppStore.setState(useAppStore.getInitialState(), true)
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

async function row(sessionId: string): Promise<BotChatTreeChat> {
  const chat = (await fixture.tree()).chats.find((entry) => entry.chatId === sessionId)
  if (!chat) {
    throw new Error('Missing real owner session row')
  }
  return chat
}

async function select(label: string): Promise<void> {
  await act(async () => {
    expect(screen.queryByRole('menuitem', { name: label })).not.toBeNull()
    fireEvent.click(screen.getByRole('menuitem', { name: label }))
    await settled(Promise.allSettled(boundary.pending))
  })
}

function newMenu(bot: Bot): void {
  render(
    <DropdownMenu defaultOpen modal={false}>
      <DropdownMenuTrigger>New</DropdownMenuTrigger>
      <DropdownMenuContent>
        <BotNewChatMenuItems
          bot={bot}
          offers={{ agents: [{ agent: 'claude' }], workspaceTabs: 'all' }}
        />
      </DropdownMenuContent>
    </DropdownMenu>,
    { wrapper }
  )
}

it('makes a live CLI Home from the more menu and returns Home to Chat from the context menu', async () => {
  const cli = await fixture.launch()
  render(
    <BotChatMoreButton bot={fixture.bot} chat={await row(cli.sessionId)} onOpen={() => {}} />,
    { wrapper }
  )
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Chat actions' }), {
    button: 0,
    ctrlKey: false
  })
  await select('Make Home')
  expect(fixture.bot.home).toEqual({ kind: 'cli', sessionId: cli.sessionId })
  expect(fixture.store.requireWritableRecord(cli.sessionId).cli?.endedAt).toBeNull()
  cleanup()
  render(
    <BotChatContextMenu bot={fixture.bot} chat={await row(CHAT)} onOpen={() => {}}>
      <button type="button">Chat row</button>
    </BotChatContextMenu>,
    { wrapper }
  )
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Chat row' }))
  await select('Make Home')
  expect(fixture.bot.home).toEqual({ kind: 'chat', sessionId: CHAT })
  expect(boundary.methods).toEqual(['bots.home.switch', 'bots.home.switch'])
})

it('withholds Make Home from closed Chats and ended CLI sessions', async () => {
  const side = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  await fixture.createChat(side, 'Closed side chat')
  await settled(fixture.rig.host.setSessionTabVisibility(side, false))
  const closed = await row(side)
  expect(closed.closed).toBe(true)
  expect(canMakeBotSessionHome(fixture.bot, closed)).toBe(false)
  const cli = await fixture.launch()
  await settled(recordBotCliPtyExit(cli.ptyId, true))
  const ended = await row(cli.sessionId)
  expect(ended.sessionLive).toBe(false)
  expect(canMakeBotSessionHome(fixture.bot, ended)).toBe(false)
  await makeBotSessionHome(fixture.bot, ended)
  expect(boundary.methods).toEqual([])
})

it('limits Make Home and CLI launch to local owners outside setup and teammate views', async () => {
  const cli = await fixture.launch()
  const chat = await row(cli.sessionId)
  const variants: Bot[] = [
    { ...fixture.bot, firstRun: true },
    { ...fixture.bot, shareViewer: { accountId: 'viewer', ownerName: null, teammates: [] } },
    stampBotHost('runtime:paired', fixture.bot)
  ]
  for (const bot of variants) {
    expect(canMakeBotSessionHome(bot, chat)).toBe(false)
    expect(canLaunchBotCliSession(bot)).toBe(false)
    newMenu(bot)
    expect(screen.queryByRole('menuitem', { name: 'New CLI session (Claude Code)' })).toBeNull()
    expect(buildBotNewChatSearchOptions(bot, []).some((option) => option.botCli)).toBe(false)
    cleanup()
  }
  expect(canLaunchBotCliSession(fixture.bot, 'person:another-workspace')).toBe(false)
  expect(canLaunchBotCliSession({ ...fixture.bot, agent: 'codex' })).toBe(false)
})

it('launches a CLI session from the new menu and reveals its persisted pane without moving Home', async () => {
  newMenu(fixture.bot)
  await select('New CLI session (Claude Code)')
  const cli = fixture.store.listRecords().find((record) => record.kind === 'cli')
  expect(cli?.cli).toBeDefined()
  const pane = parsePaneKey(cli?.cli?.paneKey ?? '')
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
  expect(fixture.bot.chatSessionId).toBe(CHAT)
  expect(fixture.bot.home).toBeUndefined()
  expect(boundary.methods).toEqual(['bots.cli.launch'])
})

it('finds New CLI session through the matching bot search option', async () => {
  const options = buildBotNewChatSearchOptions(fixture.bot, [{ agent: 'claude' }])
  const matches = findMatchingTabAgentLaunchOptions('cli', options)
  expect(matches.map((option) => option.label)).toEqual(['New CLI session (Claude Code)'])
  expect(matches[0]?.botCli).toBe(fixture.bot)
})

it('shows owner errors for Home switching and CLI launch failures', async () => {
  const cli = await fixture.launch()
  const chat = await row(cli.sessionId)
  boundary.failure = true
  await makeBotSessionHome(fixture.bot, chat)
  await launchBotCliSession(fixture.bot)
  expect(toast.error).toHaveBeenNthCalledWith(1, 'Something went wrong. Try again.')
  expect(toast.error).toHaveBeenNthCalledWith(2, 'Something went wrong. Try again.')
  expect(boundary.reveal).not.toHaveBeenCalled()
})
