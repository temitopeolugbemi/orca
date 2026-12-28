// @vitest-environment happy-dom
// @orca-isolated-worker -- Home tabs consume real owner session records and RPC reads.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import {
  botCliChatTreeFixture,
  CHAT,
  TEAM_CHAT
} from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import { isBotHomeTab, selectLocalBotHomeTabs } from '../../../../shared/bots/bot-home-tab'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { isDesktopBotHomeTab, readDesktopHomeTabAddress } from './bot-home-tab-address'
import { isBotChatSession, isBotChatTab } from './bot-workspace'
import { botHomeTabMove, installBotHomeTabPlacement } from './bot-home-tab-placement'
import { homeBotLookupFor, displayedTabOrder } from './bot-home-tab-order'
import { findPinnedHomeTabId } from '../tab-bar/model/pinned-home-tab'
import type { TabBarItem } from '../tab-bar/model/tab-bar-item-model'
import { BotHomeChat } from './BotHomeChat'
import TabBar from '../tab-bar/TabBar'
import {
  seedCliHomeTabs,
  cliHomeTabsWrapper as wrapper,
  WORKSPACE,
  GROUP
} from './bot-cli-home-tabs.test-fixture'
import type * as BotHosts from '@/lib/bot-hosts'
import type * as BotRefresh from '@/lib/bot-host-refresh'

const boundary = vi.hoisted(() => ({
  methods: new Array<string>(),
  revealChat: vi.fn(async () => 'revealed'),
  pending: new Set<Promise<unknown>>()
}))
let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
let seeded: Awaited<ReturnType<typeof seedCliHomeTabs>>
let stopPlacement: (() => void) | undefined
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (_bot: unknown, method: string, params: Record<string, unknown>) => {
    boundary.methods.push(method)
    const result = fixture.call(method, params)
    boundary.pending.add(result)
    return result
  }
}))
vi.mock('@/lib/bot-host-refresh', async (importOriginal) => ({
  ...(await importOriginal<typeof BotRefresh>()),
  refreshBotHost: async () => {}
}))
vi.mock('@/lib/agent-session/open/structured-session-restore', () => ({
  revealStructuredSession: boundary.revealChat
}))
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

beforeEach(async () => {
  vi.clearAllMocks()
  boundary.methods.length = 0
  boundary.pending.clear()
  stopPlacement = undefined
  useAppStore.setState(useAppStore.getInitialState(), true)
  fixture = await botCliChatTreeFixture()
  seeded = await seedCliHomeTabs(fixture)
})
afterEach(async () => {
  cleanup()
  stopPlacement?.()
  seeded?.stop()
  publishBots([], { threadReplies: false, webhooks: false })
  await fixture?.close()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('pins the real CLI Home first and releases the permanent Chat lock', async () => {
  stopPlacement = installBotHomeTabPlacement()
  await settled(Promise.allSettled(boundary.pending))
  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[WORKSPACE] ?? []
  expect(tabs.find((tab) => tab.id === seeded.unified.id)?.isPinned).toBe(true)
  expect(tabs.find((tab) => tab.id === seeded.chat.id)?.isPinned).toBe(false)
  expect(state.groupsByWorktree[WORKSPACE]?.[0]?.tabOrder).toEqual([
    seeded.unified.id,
    seeded.chat.id
  ])
  expect(isBotChatTab(seeded.chat, state)).toBe(false)
  expect(isBotChatSession([fixture.bot], CHAT)).toBe(false)
  expect(fixture.store.requireWritableRecord(seeded.cli.sessionId).cli?.endedAt).toBeNull()
})

it('puts the CLI Home in the fixed slot and displayed order using its own folder and host', () => {
  expect(botHomeTabMove(useAppStore.getState(), WORKSPACE, fixture.bot)).toEqual({
    kind: 'order',
    groupId: GROUP,
    tabOrder: [seeded.unified.id, seeded.chat.id]
  })
  const lookup = homeBotLookupFor([fixture.bot], WORKSPACE)
  expect(findPinnedHomeTabId(seeded.items(), lookup)).toBe(seeded.terminal.id)
  expect(
    displayedTabOrder(
      [seeded.chat.id, seeded.unified.id],
      [seeded.chat, seeded.unified],
      WORKSPACE,
      lookup
    )
  ).toEqual([seeded.unified.id, seeded.chat.id])
  expect(isDesktopBotHomeTab({ ...seeded.unified, worktreeId: 'folder:other' }, fixture.bot)).toBe(
    false
  )
  expect(
    findPinnedHomeTabId(
      seeded
        .items()
        .map((item): TabBarItem =>
          item.type === 'terminal' ? { ...item, executionHostId: 'runtime:other' } : item
        ),
      lookup
    )
  ).toBeNull()
  expect(isBotHomeTab(seeded.chat, fixture.bot)).toBe(true)
  expect(isBotHomeTab(seeded.unified, fixture.bot)).toBe(false)
})

it('keeps a viewed teammate workspace on its own Chat Home while the owner Home is CLI', () => {
  const workspaceId = personWorkspaceKey({
    folderWorkspaceId: fixture.bot.folderWorkspaceId,
    botId: fixture.bot.id,
    accountId: 'member'
  })
  expect(readDesktopHomeTabAddress(fixture.bot, workspaceId)).toBeUndefined()
  expect(
    isDesktopBotHomeTab(
      { ...seeded.chat, entityId: TEAM_CHAT, worktreeId: workspaceId },
      fixture.bot
    )
  ).toBe(true)
  expect(isDesktopBotHomeTab({ ...seeded.chat, worktreeId: workspaceId }, fixture.bot)).toBe(false)
})

it('keeps every terminal duplicate outside Chat duplicate retirement', () => {
  const twin = { ...seeded.unified, id: 'twin-terminal', createdAt: 3 }
  const selection = selectLocalBotHomeTabs(
    [seeded.unified, twin],
    fixture.bot,
    undefined,
    readDesktopHomeTabAddress(fixture.bot, WORKSPACE)
  )
  expect(selection?.home.id).toBe(seeded.unified.id)
  expect(selection?.duplicates).toEqual([])
})

it('renders the CLI Home title and bot identity while the permanent Chat stays closable', async () => {
  stopPlacement = installBotHomeTabPlacement()
  await settled(Promise.allSettled(boundary.pending))
  const state = useAppStore.getState()
  const chat = state.unifiedTabsByWorktree[WORKSPACE]?.find((tab) => tab.id === seeded.chat.id)
  if (chat?.contentType !== 'agent-session') {
    throw new Error('Permanent Chat tab disappeared')
  }
  render(
    <TabBar
      tabs={[seeded.terminal]}
      agentSessionTabs={[{ ...chat, contentType: 'agent-session' }]}
      tabBarOrder={[seeded.chat.id, seeded.terminal.id]}
      activeTabId={seeded.chat.id}
      activeTabType="agent-session"
      worktreeId={WORKSPACE}
      groupId={GROUP}
      expandedPaneByTabId={{}}
      showAgentLaunchItems={false}
      onActivate={() => {}}
      onActivateAgentSession={() => {}}
      onClose={() => {}}
      onCloseOthers={() => {}}
      onCloseToRight={() => {}}
      onCloseToLeft={() => {}}
      onNewTerminalTab={() => {}}
      onNewBrowserTab={() => {}}
      onSetCustomTitle={() => {}}
      onSetTabColor={() => {}}
      onTogglePaneExpand={() => {}}
    />,
    { wrapper }
  )
  const home = screen.queryByLabelText(
    "Home, Home: the bot's CLI session. Its automations and requests land here."
  )
  expect(home).not.toBeNull()
  expect(home?.getAttribute('data-bot-home')).toBe('')
  expect(home?.getAttribute('data-pinned')).toBe('true')
  expect(home?.textContent).toContain('R')
  expect(screen.queryByRole('button', { name: 'Close tab Permanent Chat' })).not.toBeNull()
  await act(async () => {
    await settled(Promise.allSettled(boundary.pending))
  })
})

it('does not recreate Chat while Home is CLI and reopens the actual Chat Home after a switch', async () => {
  useAppStore.setState({ unifiedTabsByWorktree: { [WORKSPACE]: [seeded.unified] } })
  await act(async () => {
    render(<BotHomeChat workspaceId={WORKSPACE} />, { wrapper })
    await settled(Promise.allSettled(boundary.pending))
  })
  expect(boundary.methods.filter((method) => method === 'bots.chat.open')).toEqual([])
  expect(boundary.revealChat).not.toHaveBeenCalled()
  const side = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  await fixture.createChat(side)
  await fixture.home('chat', side)
  await act(async () => {
    publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false })
    await settled(Promise.allSettled(boundary.pending))
  })
  expect(boundary.revealChat).toHaveBeenCalledExactlyOnceWith({
    worktreeId: WORKSPACE,
    sessionId: side,
    target: { kind: 'local' }
  })
  expect(boundary.methods.filter((method) => method === 'bots.chat.open')).toEqual([])
})
