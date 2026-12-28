// @vitest-environment happy-dom
// @orca-isolated-worker -- Labels consume real owner RPC lists and the renderer status store.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { callBotRpc } from '@/lib/bot-hosts'
import { translate } from '@/i18n/i18n'
import { buildWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows'
import {
  botCliChatTreeFixture,
  CHAT,
  TEAM_CHAT
} from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import { HOST_TEST_NOW } from '../../../../main/native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { BotChatRow } from '../../../../shared/bots/bot-chat-row'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  seedCliHomeTabs,
  cliHomeTabsWrapper as wrapper,
  WORKSPACE,
  GROUP
} from './bot-cli-home-tabs.test-fixture'
import { useBotChatPicker, mailableChats } from './use-bot-chat-picker'
import { NativeChatPaneHeader } from '../native-chat/pane/actions/NativeChatPaneHeader'
import {
  isDesktopOwnChatHome,
  desktopBotHomeOfSession,
  desktopHomeChatSessionId
} from './desktop-bot-home'
import { botItemChatTarget } from './items/bot-item-chat-target'
import { botItemChatName } from './items/BotItemsFilter'
import { useBotHomePaneKey } from './use-bot-home-pane-key'
import { useCachedBotHomePaneKey } from './use-cached-bot-home-pane-key'
import { chatTreeRead } from './bot-chat-tree-read'
import { useBotNow } from './use-bot-now'
import { BotNeedsYouSection } from './BotNeedsYouSection'
import { selectBotRowLine } from './bot-row-activity-line'
import { useAgentRowConversationNaming } from '../dashboard/rows/use-agent-row-conversation-name'
import type * as BotHosts from '@/lib/bot-hosts'

const boundary = vi.hoisted(() => ({
  pending: new Set<Promise<unknown>>(),
  reveal: vi.fn(() => true)
}))
let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
let seeded: Awaited<ReturnType<typeof seedCliHomeTabs>>
let beforeSwitch: BotChatRow[]
let beforeTree: Awaited<ReturnType<typeof fixture.tree>>
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (_bot: unknown, method: string, params: Record<string, unknown>) => {
    const result = fixture.call(method, params)
    boundary.pending.add(result)
    return result
  }
}))
vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({
  revealTerminalPane: boundary.reveal
}))
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

beforeEach(async () => {
  boundary.pending.clear()
  boundary.reveal.mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
  fixture = await botCliChatTreeFixture()
  beforeTree = await fixture.tree()
  beforeSwitch = (
    await callBotRpc<{ chats: BotChatRow[] }>(fixture.bot, 'bots.chats', {
      botId: fixture.bot.id,
      all: true
    })
  ).chats
  seeded = await seedCliHomeTabs(fixture)
})
afterEach(async () => {
  cleanup()
  seeded?.stop()
  publishBots([], { threadReplies: false, webhooks: false })
  await settled(Promise.allSettled(boundary.pending))
  await fixture?.close()
  useAppStore.setState(useAppStore.getInitialState(), true)
})
async function reads() {
  await act(async () => {
    await settled(Promise.allSettled(boundary.pending))
  })
}

it('shows the Home banner only on the actual owner Chat Home', async () => {
  const header = (
    <NativeChatPaneHeader
      tabId={seeded.chat.id}
      worktreeId={WORKSPACE}
      groupId={GROUP}
      nativeChat={{ sessionId: CHAT, agent: 'claude' }}
      focused
      colorScheme="dark"
    />
  )
  const view = render(header, { wrapper })
  expect(view.container.querySelector('[data-bot-home-banner]')).toBeNull()
  await fixture.home('chat', CHAT)
  act(() => publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false }))
  expect(view.container.querySelector('[data-bot-home-banner-name]')?.textContent).toBe('Reviewer')
  expect(desktopBotHomeOfSession(fixture.bot, TEAM_CHAT)).toEqual({ accountId: 'member' })
})

it('the live mention picker makes only CLI Home plain and mentions the Chat by id', async () => {
  const { result } = renderHook(() => useBotChatPicker('local', [fixture.bot], null, null), {
    wrapper
  })
  act(() => result.current.view(fixture.bot.id))
  await reads()
  const view = result.current.shown?.chats
  expect(view?.status).toBe('ready')
  if (view?.status !== 'ready') {
    throw new Error('Picker did not read its real host')
  }
  const home = view.chats.find((chat) => chat.id === seeded.cli.sessionId)
  const chat = view.chats.find((chat) => chat.id === CHAT)
  expect(home?.plain).toBe(true)
  expect(home?.title).toBe('Home')
  expect(chat?.plain).toBe(false)
  expect(chat?.title).toBe('Chat')
  expect(result.current.token(fixture.bot.id, chat ?? null)).toContain(
    `bot-chat:${fixture.bot.id}/${CHAT}`
  )
  expect(result.current.token(fixture.bot.id, home ?? null)).toContain(`(bot:${fixture.bot.id})`)
})

it('stale unlisted mention rows cannot turn the permanent Chat back into plain Home', () => {
  expect(beforeSwitch.find((row) => row.id === CHAT)?.home).toBe(true)
  const rows = mailableChats(beforeSwitch, [], fixture.bot, false, translate, 'en-US')
  expect(rows.find((row) => row.id === CHAT)?.plain).toBe(false)
  expect(rows.find((row) => row.id === CHAT)?.title).toBe('Chat')
  expect(rows.every((row) => !row.plain)).toBe(true)
  const listed = mailableChats(
    beforeSwitch,
    beforeTree.chats,
    fixture.bot,
    false,
    translate,
    'en-US'
  )
  expect(listed.find((row) => row.id === CHAT)?.plain).toBe(false)
  expect(listed.find((row) => row.id === CHAT)?.title).toBe('Chat')
})

it('item labels keep Chat provenance while Home identity follows a side Chat', async () => {
  const item = makeTestBotItem(1, { chat: { id: CHAT, kind: 'home', title: 'Home Chat' } })
  expect(botItemChatTarget(fixture.bot, item).isHome).toBe(false)
  expect(botItemChatName(item.chat, translate, fixture.bot)).toBe('Chat')
  expect(desktopHomeChatSessionId(fixture.bot)).toBeNull()
  expect(isDesktopOwnChatHome(fixture.bot, CHAT)).toBe(false)
  const side = '11111111-2222-4333-8444-555555555555'
  await fixture.createChat(side, 'Review')
  await fixture.home('chat', side)
  expect(desktopHomeChatSessionId(fixture.bot)).toBe(side)
  expect(isDesktopOwnChatHome(fixture.bot, side)).toBe(true)
  expect(botItemChatName({ ...item.chat, id: side, kind: 'chat' }, translate, fixture.bot)).toBe(
    'Home Chat'
  )
  expect(
    botItemChatTarget(fixture.bot, { ...item, chat: { ...item.chat, gone: true } }).sessionId
  ).toBe(CHAT)
  expect(isDesktopOwnChatHome({ ...fixture.bot, hostId: 'runtime:paired' }, CHAT)).toBe(true)
})

it('CLI Home status drives the activity line and its dashboard Home title', async () => {
  useAppStore
    .getState()
    .setAgentStatus(
      seeded.cli.paneKey,
      { state: 'working', prompt: 'Review build', agentType: 'claude' },
      'Claude'
    )
  const { result: address } = renderHook(() => useBotHomePaneKey(fixture.bot), { wrapper })
  await reads()
  expect(address.current).toBe(seeded.cli.paneKey)
  const { result: cached } = renderHook(() => useCachedBotHomePaneKey(fixture.bot), { wrapper })
  expect(cached.current).toBe(seeded.cli.paneKey)
  const rows = buildWorktreeAgentRows({
    tabs: [seeded.terminal],
    entries: [...useAppStore.getState().agentStatusByPaneKey.values()],
    now: HOST_TEST_NOW
  })
  expect(rows).toHaveLength(1)
  expect(
    selectBotRowLine(
      {
        paused: false,
        rows,
        homePaneKey: address.current,
        chatSessionId: null,
        links: [],
        waits: [],
        now: HOST_TEST_NOW
      },
      translate
    )
  ).toEqual({ kind: 'replying', place: null })
  const row = rows[0]!
  const { result: name } = renderHook(() => useAgentRowConversationNaming(row), { wrapper })
  expect(name.current).toEqual({ name: 'Home', forked: false })
})

it('keeps a pending cached Home read alive across unchanged rerenders', async () => {
  seeded.stop()
  const { result, rerender } = renderHook(({ bot }) => useCachedBotHomePaneKey(bot), {
    initialProps: { bot: { ...fixture.bot } },
    wrapper
  })
  expect(result.current).toBe(seeded.cli.paneKey)
  const pending = chatTreeRead.requestMore(fixture.bot)
  rerender({ bot: { ...fixture.bot } })
  await act(async () => {
    const tree = await settled(pending)
    expect(tree?.chats.find((row) => row.chatId === seeded.cli.sessionId)?.paneKey).toBe(
      seeded.cli.paneKey
    )
  })
  expect(result.current).toBe(seeded.cli.paneKey)
})

it('updates the cached pane when Home switches within the same bot tree', async () => {
  const next = await fixture.launch()
  await settled(chatTreeRead.requestMore(fixture.bot))
  const { result, rerender } = renderHook(({ bot }) => useCachedBotHomePaneKey(bot), {
    initialProps: { bot: { ...fixture.bot } },
    wrapper
  })
  expect(result.current).toBe(seeded.cli.paneKey)
  await fixture.home('cli', next.sessionId)
  rerender({ bot: { ...fixture.bot } })
  expect(result.current).toBe(next.paneKey)
  await fixture.home('chat', CHAT)
  rerender({ bot: { ...fixture.bot } })
  expect(result.current).toBe(
    'structured-agent-session-dddddddd-dddd-4ddd-8ddd-dddddddddddd:0bb5de13-8389-4087-a1b8-fad73c385537'
  )
})

it('CLI Home needs-you opens its terminal and ignores the permanent Chat status', async () => {
  useAppStore
    .getState()
    .setAgentStatus(
      seeded.cli.paneKey,
      { state: 'waiting', prompt: 'Approve build', agentType: 'claude' },
      'Claude'
    )
  useAppStore
    .getState()
    .setAgentStatus(chatPaneKey(CHAT), { state: 'done', prompt: '', agentType: 'claude' })
  const { result } = renderHook(() => useBotNow(fixture.bot), { wrapper })
  await reads()
  expect(result.current.needs.some((need) => need.kind === 'chat')).toBe(true)
  render(
    <BotNeedsYouSection
      bot={fixture.bot}
      asks={{ needs: result.current.needs, stoppedForSignIn: [], itemOf: () => null }}
    />,
    { wrapper }
  )
  expect(screen.queryByText('Reviewer’s CLI Home')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Open.*Reviewer/ }))
  await reads()
  expect(boundary.reveal).toHaveBeenCalledWith(
    expect.objectContaining({ tabId: seeded.pane.tabId, leafId: seeded.pane.leafId })
  )
})
