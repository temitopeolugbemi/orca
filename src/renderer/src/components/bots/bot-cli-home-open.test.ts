// @vitest-environment happy-dom
// @orca-isolated-worker -- Home navigation uses the real host's session records and RPC dispatcher.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { openBotHomeTab } from '@/lib/bot-catalog'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../native-chat/drafts/native-chat-draft-views'
import { structuredAgentSessionDraftScopeKey } from '../native-chat/drafts/native-chat-draft-scope'
import { botCliChatTreeFixture, CHAT } from '../../../../main/bots/bot-cli-chat-tree.test-fixture'
import { recordBotCliPtyExit } from '../../../../main/bots/bot-cli-session-status'
import { settled } from '../../../../main/bots/bot-cli-mailbox.test-fixture'
import { desktopBotHome } from './desktop-bot-home'
import { openBotCliSession } from './bot-cli-session-open'
import { openBotRequestSession } from './bot-request-session-open'
import type * as BotHosts from '@/lib/bot-hosts'
import type * as BotRefresh from '@/lib/bot-host-refresh'
import type { TerminalPaneRevealTarget } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-pane-reveal'
import type { Bot } from '../../../../shared/bot-types'

const boundary = vi.hoisted(() => {
  const methods: string[] = []
  return {
    reveal: vi.fn<(target: TerminalPaneRevealTarget) => boolean>(() => true),
    chat: vi.fn<(bot: Bot, sessionId: string) => Promise<boolean>>(async () => true),
    session: vi.fn(),
    composer: vi.fn(),
    methods
  }
})
let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc: async (_bot: unknown, method: string, params: Record<string, unknown>) => {
    boundary.methods.push(method)
    return fixture.call(method, params)
  }
}))
vi.mock('@/lib/bot-host-refresh', async (importOriginal) => ({
  ...(await importOriginal<typeof BotRefresh>()),
  refreshBotHost: async () => {}
}))
vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({
  revealTerminalPane: boundary.reveal
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspace: () => true
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionById: () => true
}))
vi.mock('@/lib/agent-session/open/shared-bot-chat-open', () => ({
  revealSharedBotChat: () => false
}))
vi.mock('../native-chat/composer/focus/native-chat-composer-focus-intent', () => ({
  requestNativeChatComposerFocus: boundary.composer
}))
vi.mock('./bot-session-open', () => ({
  openBotChatTab: boundary.chat,
  openBotSession: boundary.session
}))
vi.mock('../../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

beforeEach(async () => {
  vi.clearAllMocks()
  boundary.methods.length = 0
  fixture = await botCliChatTreeFixture()
  useAppStore.setState({ fetchFolderWorkspaces: async () => {} })
  writeNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT), '')
  vi.spyOn(toast, 'info').mockReturnValue(1)
  vi.spyOn(toast, 'error').mockReturnValue(1)
})
afterEach(async () => {
  await fixture?.close()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('opens the owner CLI Home through status without creating or focusing a Chat', async () => {
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  expect(await settled(openBotHomeTab(fixture.bot))).toBe(true)
  expect(boundary.methods).toEqual(['bots.cli.status'])
  expect(boundary.reveal).toHaveBeenCalledOnce()
  expect(boundary.composer).not.toHaveBeenCalled()
})

it('keeps a CLI Home draft in Chat and explains the destination once', async () => {
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  expect(await settled(openBotHomeTab(fixture.bot, { draft: 'Prepare the weekly update' }))).toBe(
    true
  )
  expect(boundary.methods).toEqual(['bots.chat.open'])
  expect(readNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT))).toBe(
    'Prepare the weekly update'
  )
  expect(toast.info).toHaveBeenCalledExactlyOnceWith(
    'Draft opened in Chat because Home is a CLI session.'
  )
  expect(boundary.reveal).not.toHaveBeenCalled()
  expect(boundary.composer).toHaveBeenCalledExactlyOnceWith(`structured-agent-session-${CHAT}`, {
    revealDraft: true
  })
})

it('opens a side-chat Home by its own identity rather than the permanent Chat', async () => {
  const side = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  await fixture.createChat(side)
  await fixture.home('chat', side)
  expect(await openBotHomeTab(fixture.bot)).toBe(true)
  expect(boundary.chat).toHaveBeenCalledExactlyOnceWith(fixture.bot, side)
  expect(boundary.methods).toEqual([])
})

it('opens a draft unsent in the side-chat Home and focuses that composer', async () => {
  const side = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  await fixture.createChat(side)
  await fixture.home('chat', side)
  writeNativeChatDraftCache(structuredAgentSessionDraftScopeKey(side), '')
  writeNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT), 'Keep my Chat draft')
  expect(await settled(openBotHomeTab(fixture.bot, { draft: 'Prepare the weekly update' }))).toBe(
    true
  )
  expect(readNativeChatDraftCache(structuredAgentSessionDraftScopeKey(side))).toBe(
    'Prepare the weekly update'
  )
  expect(readNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT))).toBe(
    'Keep my Chat draft'
  )
  expect(boundary.chat).toHaveBeenCalledExactlyOnceWith(fixture.bot, side)
  expect(boundary.composer).toHaveBeenCalledExactlyOnceWith(`structured-agent-session-${side}`, {
    revealDraft: true
  })
  expect(boundary.methods).toEqual([])
  expect(boundary.reveal).not.toHaveBeenCalled()
  expect(toast.info).not.toHaveBeenCalled()
})

it('keeps a Chat Home draft unsent in Chat with focus and no CLI notice', async () => {
  await fixture.home('chat', CHAT)
  expect(await settled(openBotHomeTab(fixture.bot, { draft: 'Review this draft' }))).toBe(true)
  expect(readNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT))).toBe(
    'Review this draft'
  )
  expect(boundary.methods).toEqual(['bots.chat.open'])
  expect(boundary.composer).toHaveBeenCalledExactlyOnceWith(`structured-agent-session-${CHAT}`, {
    revealDraft: true
  })
  expect(toast.info).not.toHaveBeenCalled()
  expect(boundary.reveal).not.toHaveBeenCalled()
})

it('leaves drafts and composer focus alone when the side-chat Home cannot open', async () => {
  const side = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  await fixture.createChat(side)
  await fixture.home('chat', side)
  writeNativeChatDraftCache(structuredAgentSessionDraftScopeKey(side), 'Keep my side draft')
  boundary.chat.mockResolvedValueOnce(false)
  expect(await settled(openBotHomeTab(fixture.bot, { draft: 'Do not place this draft' }))).toBe(
    false
  )
  expect(readNativeChatDraftCache(structuredAgentSessionDraftScopeKey(side))).toBe(
    'Keep my side draft'
  )
  expect(readNativeChatDraftCache(structuredAgentSessionDraftScopeKey(CHAT))).toBe('')
  expect(boundary.composer).not.toHaveBeenCalled()
  expect(toast.info).not.toHaveBeenCalled()
})

it('leaves a cancelled CLI Home open without changing focus', async () => {
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  expect(await settled(openBotHomeTab(fixture.bot, { current: () => false }))).toBe(false)
  expect(boundary.reveal).not.toHaveBeenCalled()
})

it('reports an ended CLI destination without revealing its old pane', async () => {
  const cli = await fixture.launch()
  await settled(recordBotCliPtyExit(cli.ptyId, true))
  expect(await settled(openBotCliSession(fixture.bot, cli.sessionId))).toBe(false)
  expect(toast.info).toHaveBeenCalledExactlyOnceWith('This CLI session has ended.')
  expect(boundary.reveal).not.toHaveBeenCalled()
})

it('keeps a request addressed to Chat on Chat while Home is CLI', async () => {
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  await settled(openBotRequestSession(fixture.bot, CHAT))
  expect(boundary.session).toHaveBeenCalledExactlyOnceWith(fixture.bot, CHAT)
  expect(boundary.reveal).not.toHaveBeenCalled()
})

it('opens a request addressed to a former CLI Home at that CLI session', async () => {
  const cli = await fixture.launch()
  await settled(openBotRequestSession(fixture.bot, cli.sessionId))
  expect(boundary.methods).toEqual(['bots.chats', 'bots.cli.status'])
  expect(boundary.reveal).toHaveBeenCalledOnce()
  expect(boundary.session).not.toHaveBeenCalled()
})

it('keeps paired hosts on their legacy Chat Home identity', async () => {
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  expect(desktopBotHome({ ...fixture.bot, hostId: 'runtime:paired' })).toEqual({
    kind: 'chat',
    sessionId: CHAT
  })
})
