// @vitest-environment happy-dom
// @orca-isolated-worker -- Uses the owner RPC dispatcher and stored session names.
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useStructuredChatTabNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import {
  readStructuredChatTabName,
  readStructuredChatSessionNamingOnTabHost
} from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { translate } from '@/i18n/i18n'
import {
  getStructuredChatTabNames,
  useStructuredChatTabNames
} from '@/runtime/native-chat/naming/structured-chat-name-observation'
import {
  getStructuredAgentSessionStatusFeed,
  resetStructuredAgentSessionStatusFeedsForTests
} from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AgentSessionStatusEvent } from '../../../../shared/agent-session/agent-session-wire'
import { BOT_HOME_NAME } from '../../../../shared/bots/bot-home-of'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { botCliChatTreeFixture, CHAT } from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import TabBar from '../tab-bar/TabBar'
import { getTabDragLabel } from '../tab-bar/model/tab-bar-item-label'
import {
  seedCliHomeTabs,
  cliHomeTabsWrapper as wrapper,
  WORKSPACE,
  GROUP
} from './bot-cli-home-tabs.test-fixture'
import type * as BotHosts from '@/lib/bot-hosts'
import type * as BotRefresh from '@/lib/bot-host-refresh'
import type * as Subscriptions from '@/runtime/native-chat/requests/structured-agent-session-subscriptions'
import { desktopBotChatTabName } from './bot-chat-tab-name'
import { useBotTabHome } from '../tab-bar/model/use-bot-tab-home'

const boundary = vi.hoisted(
  (): {
    emit?: (event: AgentSessionStatusEvent) => void
    pending: Set<Promise<unknown>>
  } => ({
    pending: new Set<Promise<unknown>>()
  })
)
let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
let seeded: Awaited<ReturnType<typeof seedCliHomeTabs>>
let stopFeed: (() => void) | undefined

vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: (_bot: unknown, method: string, params: Record<string, unknown>) => {
    const result = fixture.call(method, params)
    boundary.pending.add(result)
    return result
  }
}))
vi.mock('@/lib/bot-host-refresh', async (importOriginal) => ({
  ...(await importOriginal<typeof BotRefresh>()),
  refreshBotHost: async () => {}
}))
vi.mock(
  '@/runtime/native-chat/requests/structured-agent-session-subscriptions',
  async (importOriginal) => ({
    ...(await importOriginal<typeof Subscriptions>()),
    subscribeStructuredAgentSessionStatus: async (
      _target: unknown,
      emit: (event: AgentSessionStatusEvent) => void
    ) => {
      boundary.emit = emit
      return { unsubscribe: () => {} }
    }
  })
)
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

async function publishName(name = BOT_HOME_NAME): Promise<void> {
  await fixture.store.setUserConversationName(CHAT, name, 'rename')
  const record = fixture.store.requireWritableRecord(CHAT)
  expect(record.conversationName).toBe(name)
  expect(record.conversationNameSource).toBe('user')
  if (!boundary.emit) {
    throw new Error('Naming stream did not subscribe')
  }
  boundary.emit({
    type: 'snapshot',
    sessions: [],
    conversationNames: [
      {
        sessionId: CHAT,
        conversationName: record.conversationName ?? null,
        conversationNameSource: record.conversationNameSource,
        forkedFrom: null
      }
    ]
  })
}

beforeEach(async () => {
  vi.clearAllMocks()
  boundary.pending.clear()
  useAppStore.setState(useAppStore.getInitialState(), true)
  fixture = await botCliChatTreeFixture()
  seeded = await seedCliHomeTabs(fixture)
  stopFeed = getStructuredAgentSessionStatusFeed({ kind: 'local' }).activate()
  await publishName()
})

afterEach(async () => {
  cleanup()
  stopFeed?.()
  resetStructuredAgentSessionStatusFeedsForTests()
  seeded?.stop()
  publishBots([], { threadReplies: false, webhooks: false })
  await fixture?.close()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function renderTabs() {
  return render(
    <TabBar
      tabs={[seeded.terminal]}
      agentSessionTabs={[seeded.chat]}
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
}

it('describes the permanent Chat as main chat while Home is another session', async () => {
  const item = seeded.items().find((tab) => tab.type === 'agent-session')
  if (!item) {
    throw new Error('Missing permanent Chat item')
  }
  const home = renderHook(() => useBotTabHome(item, WORKSPACE), { wrapper })
  expect(home.result.current.identityDetail).toBe(
    "Chat: the bot's main chat. Home is another session."
  )
  const side = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  await fixture.createChat(side)
  await act(async () => {
    await fixture.home('chat', side)
    publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false })
  })
  expect(home.result.current.identityDetail).toBe(
    "Chat: the bot's main chat. Home is another session."
  )
  await act(async () => {
    await fixture.home('chat', CHAT)
    publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false })
    await settled(Promise.allSettled(boundary.pending))
  })
  expect(home.result.current.identityDetail).toBe(
    "Home: the bot's main chat. Its memory, automations and requests from others land here."
  )
})

it('titles the permanent Chat from its stored Home name while a CLI session is Home', async () => {
  renderTabs()
  const naming = renderHook(() => useStructuredChatTabNaming(seeded.chat), { wrapper })
  expect(document.querySelector('[data-tab-title="Chat"]')).not.toBeNull()
  expect(naming.result.current.name).toBe('Chat')
  expect(readStructuredChatTabName(seeded.chat, useAppStore.getState())).toBe('Chat')
  expect(getStructuredChatTabNames().get(seeded.chat)?.savedName).toBe('Chat')
  expect(
    readStructuredChatSessionNamingOnTabHost(seeded.chat, CHAT, useAppStore.getState())?.name
  ).toBe('Chat')
  const chatItem = seeded.items().find((item) => item.type === 'agent-session')
  if (!chatItem) {
    throw new Error('Missing permanent Chat item')
  }
  expect(getTabDragLabel(chatItem, true, naming.result.current.name)).toBe('Chat')
  const record = fixture.store.requireWritableRecord(CHAT)
  expect(record.conversationName).toBe(BOT_HOME_NAME)
  expect(record.conversationNameSource).toBe('user')
  await act(async () => {
    await settled(Promise.allSettled(boundary.pending))
  })
})

it('keeps a Home title without user provenance and other sessions unchanged', () => {
  const name = { sessionId: CHAT, conversationName: BOT_HOME_NAME }
  expect(desktopBotChatTabName(seeded.chat, fixture.bot, name, 'Home', translate)).toBe('Home')
  expect(
    desktopBotChatTabName(
      { ...seeded.chat, entityId: 'another-chat' },
      fixture.bot,
      { ...name, conversationNameSource: 'user' },
      'Home',
      translate
    )
  ).toBe('Home')
})

it('keeps teammate share and paired tab names outside the owner Chat title rule', () => {
  const name = getStructuredAgentSessionStatusFeed({ kind: 'local' }).getNamingSnapshot().get(CHAT)
  const personTab = {
    ...seeded.chat,
    worktreeId: personWorkspaceKey({
      folderWorkspaceId: fixture.bot.folderWorkspaceId,
      botId: fixture.bot.id,
      accountId: 'member'
    })
  }
  expect(desktopBotChatTabName(personTab, fixture.bot, name, 'Home', translate)).toBe('Home')
  expect(
    desktopBotChatTabName(
      seeded.chat,
      {
        ...fixture.bot,
        shareViewer: { accountId: 'viewer', ownerName: null, teammates: [] }
      },
      name,
      'Home',
      translate
    )
  ).toBe('Home')
  expect(
    desktopBotChatTabName(
      { ...seeded.chat, executionHostId: 'runtime:paired' },
      stampBotHost('runtime:paired', fixture.bot),
      name,
      'Home',
      translate
    )
  ).toBe('Home')
})

it('retitles the permanent Chat for a side-chat Home and restores Home on return', async () => {
  await fixture.home('chat', CHAT)
  publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false })
  const naming = renderHook(() => useStructuredChatTabNaming(seeded.chat), { wrapper })
  expect(naming.result.current.name).toBe('Home')
  const observed = renderHook(() => useStructuredChatTabNames(), { wrapper })
  expect(observed.result.current.get(seeded.chat)?.savedName).toBe('Home')
  const side = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  await fixture.createChat(side)
  await act(async () => {
    await fixture.home('chat', side)
    publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false })
  })
  renderTabs()
  expect(document.querySelector('[data-tab-title="Chat"]')).not.toBeNull()
  expect(naming.result.current.name).toBe('Chat')
  expect(observed.result.current.get(seeded.chat)?.savedName).toBe('Chat')
  await act(async () => {
    await fixture.home('chat', CHAT)
    publishBots([{ ...fixture.bot }], { threadReplies: false, webhooks: false })
    await settled(Promise.allSettled(boundary.pending))
  })
  expect(naming.result.current.name).toBe('Home')
  expect(readStructuredChatTabName(seeded.chat, useAppStore.getState())).toBe('Home')
  expect(observed.result.current.get(seeded.chat)?.savedName).toBe('Home')
  expect(document.querySelector('[data-tab-title="Home"][data-bot-home]')).not.toBeNull()
})

it('preserves owner conversation names and Change Title on the permanent Chat', async () => {
  await publishName('Release planning')
  const naming = renderHook(() => useStructuredChatTabNaming(seeded.chat), { wrapper })
  renderTabs()
  expect(document.querySelector('[data-tab-title="Release planning"]')).not.toBeNull()
  expect(naming.result.current.name).toBe('Release planning')
  expect(readStructuredChatTabName(seeded.chat, useAppStore.getState())).toBe('Release planning')
  cleanup()
  await publishName()
  seeded.chat.customLabel = 'My chat title'
  renderTabs()
  expect(document.querySelector('[data-tab-title="My chat title"]')).not.toBeNull()
  expect(readStructuredChatTabName(seeded.chat, useAppStore.getState())).toBe('My chat title')
  const chatItem = seeded.items().find((item) => item.type === 'agent-session')
  if (!chatItem) {
    throw new Error('Missing permanent Chat item')
  }
  expect(getTabDragLabel(chatItem, true, 'Chat')).toBe('My chat title')
  await act(async () => {
    await settled(Promise.allSettled(boundary.pending))
  })
})
