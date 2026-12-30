// @vitest-environment happy-dom
// @orca-isolated-worker -- Names use the real owner tree, terminal store, rows and tab bar.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import { botCliChatTreeFixture, CHAT } from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import { recordBotCliPtyExit } from '../../../../main/bots/bot-cli-session-status'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { seedCliHomeTabs, WORKSPACE } from './bot-cli-home-tabs.test-fixture'
import { addNamedCli, renderCliNames } from './bot-cli-session-name.test-fixture'
import { chatTreeRead } from './bot-chat-tree-read'
import { useCachedBotCliTab } from './use-cached-bot-cli-tab'
import type * as BotHosts from '@/lib/bot-hosts'
import type * as BotRefresh from '@/lib/bot-host-refresh'

const boundary = vi.hoisted(() => ({
  pending: new Set<Promise<unknown>>(),
  treeReads: 0
}))
let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
let seeded: Awaited<ReturnType<typeof seedCliHomeTabs>>

vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (_bot: unknown, method: string, params: Record<string, unknown>) => {
    if (method === 'bots.chatTree') {
      boundary.treeReads += 1
    }
    const result = fixture.call(method, params)
    boundary.pending.add(result)
    return result
  }
}))
vi.mock('@/lib/bot-host-refresh', async (importOriginal) => ({
  ...(await importOriginal<typeof BotRefresh>()),
  refreshBotHost: async () => {}
}))
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

beforeEach(async () => {
  boundary.pending.clear()
  boundary.treeReads = 0
  useAppStore.setState(useAppStore.getInitialState(), true)
  fixture = await botCliChatTreeFixture()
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

async function namedSession(title: string) {
  const session = await addNamedCli(fixture, title)
  const tree = await settled(chatTreeRead.requestMore(fixture.bot))
  const chat = tree?.chats.find((row) => row.chatId === session.cli.sessionId)
  if (!chat) {
    throw new Error('Real owner tree did not contain the live CLI session')
  }
  return { ...session, chat }
}

it('removes a 12-digit Orca message id from both live rows and their tab', async () => {
  const session = await namedSession('Orca mail message msg_123456abcdef')
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names()).toEqual({
    panel: 'Orca mail message · CLI session · Live',
    sidebar: 'Orca mail message · CLI session · Live',
    tab: 'Orca mail message'
  })
})

it('removes a 64-digit Orca message id from both live rows and their tab', async () => {
  const session = await namedSession(
    'Orca mail message msg_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  )
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names()).toEqual({
    panel: 'Orca mail message · CLI session · Live',
    sidebar: 'Orca mail message · CLI session · Live',
    tab: 'Orca mail message'
  })
})

it('uses CLI session when a live name contains only an Orca message id', async () => {
  const session = await namedSession('msg_abcdef123456')
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names()).toEqual({
    panel: 'CLI session · Live',
    sidebar: 'CLI session · Live',
    tab: 'CLI session'
  })
})

it('preserves a symbolic topic after removing an Orca message id', async () => {
  const session = await namedSession('🦊 msg_abcdef123456')
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names()).toEqual({
    panel: '🦊 · CLI session · Live',
    sidebar: '🦊 · CLI session · Live',
    tab: '🦊'
  })
})

it('keeps the agent name on both live CLI rows and their tab before a topic exists', async () => {
  const session = await namedSession('Claude Code')
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names()).toEqual({
    panel: 'Claude Code · CLI session · Live',
    sidebar: 'Claude Code · CLI session · Live',
    tab: 'Claude Code'
  })
})

it('keeps topic names on both live CLI rows and their tab', async () => {
  const session = await namedSession('Fix login bug')
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names()).toEqual({
    panel: 'Fix login bug · CLI session · Live',
    sidebar: 'Fix login bug · CLI session · Live',
    tab: 'Fix login bug'
  })
})

it('keeps message ids in a plain terminal beside bot CLI sessions', async () => {
  const session = await namedSession('Fix login bug')
  const terminal = { ...session.terminal, id: 'plain-terminal', title: 'Trace msg_123456abcdef' }
  const view = renderCliNames(fixture, session.chat, terminal)
  expect(view.names()).toEqual({
    panel: 'Fix login bug · CLI session · Live',
    sidebar: 'Fix login bug · CLI session · Live',
    tab: 'Trace msg_123456abcdef'
  })
})

it('keeps Home on both CLI Home rows and their tab despite a mail title', async () => {
  const tree = await fixture.tree()
  const chat = tree.chats.find((row) => row.chatId === seeded.cli.sessionId)
  if (!chat) {
    throw new Error('Real owner tree did not contain CLI Home')
  }
  const terminal = { ...seeded.terminal, title: 'Orca mail message msg_123456abcdef' }
  useAppStore.setState({ tabsByWorktree: { [WORKSPACE]: [terminal] } })
  const view = renderCliNames(fixture, chat, terminal)
  expect(view.names()).toEqual({
    panel: 'Home · CLI Home · Live',
    sidebar: 'Home · CLI Home · Live',
    tab: 'Home'
  })
})

it('cleans punctuation around removed message ids and preserves unrelated title bytes', async () => {
  const session = await namedSession('Orca mail message (msg_123456abcdef), [msg_abcdef123456]')
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names()).toEqual({
    panel: 'Orca mail message · CLI session · Live',
    sidebar: 'Orca mail message · CLI session · Live',
    tab: 'Orca mail message'
  })
  await act(async () => {
    getAppLiveTabTitleStore()?.applyUpdates({
      terminalTitles: [[session.terminal.id, 'Fix  login: msg_123456abcdef0 / msg_lifecycle_v1!']]
    })
  })
  expect(view.names()).toEqual({
    panel: 'Fix  login: msg_123456abcdef0 / msg_lifecycle_v1! · CLI session · Live',
    sidebar: 'Fix  login: msg_123456abcdef0 / msg_lifecycle_v1! · CLI session · Live',
    tab: 'Fix  login: msg_123456abcdef0 / msg_lifecycle_v1!'
  })
})

it('cleans live title updates without changing the stored terminal title', async () => {
  const session = await namedSession('Claude Code')
  const view = renderCliNames(fixture, session.chat, session.terminal)
  await act(async () => {
    getAppLiveTabTitleStore()?.applyUpdates({
      terminalTitles: [[session.terminal.id, '✳ Orca mail message msg_123456abcdef']]
    })
  })
  expect(view.names()).toEqual({
    panel: 'Orca mail message · CLI session · Live',
    sidebar: 'Orca mail message · CLI session · Live',
    tab: 'Orca mail message'
  })
  expect(useAppStore.getState().tabsByWorktree[WORKSPACE]?.at(-1)?.title).toBe('Claude Code')
})

it('removes the other hash-based Orca mail id formats from rows and tabs', async () => {
  const session = await namedSession(
    'Orca mail message msg_item_0123456789abcdef0123456789abcdef ' +
      'msg_stop_0123456789abcdef01234567 msg_rest_0123456789abcdef01234567 ' +
      'msg_allow_reason_0123456789abcdef01234567 msg_bgwake_0123456789abcdef01234567 ' +
      'msg_chaterr_0123456789abcdef01234567 msg_followup_0123456789abcdef01234567'
  )
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names()).toEqual({
    panel: 'Orca mail message · CLI session · Live',
    sidebar: 'Orca mail message · CLI session · Live',
    tab: 'Orca mail message'
  })
})

it('cleans session-file and custom names using the existing terminal title precedence', async () => {
  const session = await namedSession('Claude Code')
  const terminal: TerminalTab = {
    ...session.terminal,
    aiVaultTitle: {
      agent: 'claude',
      sessionId: session.cli.sessionId,
      title: 'Orca mail message msg_123456abcdef',
      kind: 'named'
    }
  }
  useAppStore.setState({ tabsByWorktree: { [WORKSPACE]: [seeded.terminal, terminal] } })
  const view = renderCliNames(fixture, session.chat, terminal)
  expect(view.names()).toEqual({
    panel: 'Orca mail message · CLI session · Live',
    sidebar: 'Orca mail message · CLI session · Live',
    tab: 'Orca mail message'
  })
  cleanup()
  const custom = { ...terminal, customTitle: 'Fix login bug msg_abcdef123456' }
  useAppStore.setState({ tabsByWorktree: { [WORKSPACE]: [seeded.terminal, custom] } })
  expect(renderCliNames(fixture, session.chat, custom).names()).toEqual({
    panel: 'Fix login bug · CLI session · Live',
    sidebar: 'Fix login bug · CLI session · Live',
    tab: 'Fix login bug'
  })
})

it('recognizes a side CLI tab when the existing cached tree lands without starting a host read', async () => {
  await fixture.home('chat', CHAT)
  publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false })
  const session = await addNamedCli(fixture, 'Orca mail message msg_123456abcdef')
  const chat = (await fixture.tree()).chats.find((row) => row.chatId === session.cli.sessionId)
  if (!chat) {
    throw new Error('Real owner tree did not contain the new CLI session')
  }
  const reads = boundary.treeReads
  const view = renderCliNames(fixture, chat, session.terminal)
  await act(async () => {
    await settled(Promise.allSettled(boundary.pending))
  })
  expect(boundary.treeReads).toBe(reads)
  expect(view.names().tab).toBe('Orca mail message msg_123456abcdef')
  await act(async () => {
    await settled(chatTreeRead.requestMore(fixture.bot))
  })
  expect(view.names()).toEqual({
    panel: 'Orca mail message · CLI session · Live',
    sidebar: 'Orca mail message · CLI session · Live',
    tab: 'Orca mail message'
  })
})

it('limits cached CLI tab recognition to the local owner and the matching folder and tab', async () => {
  const session = await namedSession('Orca mail message msg_123456abcdef')
  const { result } = renderHook(() => [
    useCachedBotCliTab(fixture.bot, WORKSPACE, session.terminal.id),
    useCachedBotCliTab(
      { ...fixture.bot, shareViewer: { accountId: 'viewer', ownerName: null, teammates: [] } },
      WORKSPACE,
      session.terminal.id
    ),
    useCachedBotCliTab(stampBotHost('runtime:paired', fixture.bot), WORKSPACE, session.terminal.id),
    useCachedBotCliTab(fixture.bot, 'folder:another-bot', session.terminal.id),
    useCachedBotCliTab(fixture.bot, WORKSPACE, 'unlisted-terminal'),
    useCachedBotCliTab(null, WORKSPACE, session.terminal.id),
    useCachedBotCliTab(fixture.bot, WORKSPACE, null)
  ])
  expect(result.current).toEqual([true, false, false, false, false, false, false])
})

it('stops retitling a terminal after its cached CLI session ends', async () => {
  const session = await namedSession('Orca mail message msg_123456abcdef')
  const view = renderCliNames(fixture, session.chat, session.terminal)
  expect(view.names().tab).toBe('Orca mail message')
  await act(async () => {
    await settled(recordBotCliPtyExit(session.cli.ptyId, true))
    await settled(chatTreeRead.requestMore(fixture.bot))
  })
  expect(view.names().tab).toBe('Orca mail message msg_123456abcdef')
})
