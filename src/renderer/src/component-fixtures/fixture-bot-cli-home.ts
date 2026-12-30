import type { BotChatTreeChat } from '../../../shared/bots/bot-chat-tree'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { fixtureChat } from './fixture-bot-panel'
import type { TerminalTab } from '../../../shared/workspace-layout/terminal-tab-types'
import type { AgentSessionConversationName } from '../../../shared/agent-session/agent-session-wire'
import { BOT_HOME_NAME } from '../../../shared/bots/bot-home-of'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'

export const CLI_HOME_SESSION_ID = 'cli-home'
export const CLI_HOME_TAB_ID = 'cli-home-tab'
export const CLI_HOME_PANE_KEY = makePaneKey(
  CLI_HOME_TAB_ID,
  '10000000-0000-4000-8000-000000000001'
)

export function fixtureCliHomeRows(ownerChatId: string): BotChatTreeChat[] {
  const now = Date.now()
  return [
    fixtureChat(CLI_HOME_SESSION_ID, 'Home', {
      kind: 'cli',
      origin: 'home',
      sessionLive: true,
      paneKey: CLI_HOME_PANE_KEY,
      lastActiveAt: now
    }),
    fixtureChat('cli-side', 'CLI session', {
      kind: 'cli',
      sessionLive: true,
      paneKey: makePaneKey('cli-side-tab', '10000000-0000-4000-8000-000000000002'),
      lastActiveAt: now - 60_000
    }),
    fixtureChat('cli-review', 'CLI session', {
      kind: 'cli',
      sessionLive: true,
      paneKey: makePaneKey('cli-review-tab', '10000000-0000-4000-8000-000000000003'),
      lastActiveAt: now - 90_000
    }),
    fixtureChat('cli-agent', 'CLI session', {
      kind: 'cli',
      sessionLive: true,
      paneKey: makePaneKey('cli-agent-tab', '10000000-0000-4000-8000-000000000004'),
      lastActiveAt: now - 100_000
    }),
    fixtureChat('cli-mail', 'CLI session', {
      kind: 'cli',
      sessionLive: true,
      paneKey: makePaneKey('cli-mail-tab', '10000000-0000-4000-8000-000000000005'),
      lastActiveAt: now - 110_000
    }),
    fixtureChat('cli-topic', 'CLI session', {
      kind: 'cli',
      sessionLive: true,
      paneKey: makePaneKey('cli-topic-tab', '10000000-0000-4000-8000-000000000006'),
      lastActiveAt: now - 115_000
    }),
    fixtureChat('cli-ended', 'CLI session', {
      kind: 'cli',
      sessionLive: false,
      closed: true,
      closedAt: now - 2 * 60_000,
      lastActiveAt: now - 2 * 60_000
    }),
    fixtureChat(ownerChatId, 'Chat', {
      kind: 'chat',
      ownerChat: true,
      tab: true,
      lastActiveAt: now - 3 * 60_000
    })
  ]
}

export function fixtureCliTerminalTabs(workspaceId: string): TerminalTab[] {
  const terminals: [string, string][] = [
    [CLI_HOME_TAB_ID, '✳ Build notes'],
    ['cli-side-tab', '✳ Release notes'],
    ['cli-review-tab', '✳ Review queue'],
    ['cli-agent-tab', 'Claude Code'],
    ['cli-mail-tab', 'Orca mail message msg_123456abcdef'],
    ['cli-topic-tab', 'Fix login bug']
  ]
  return terminals.map(([id, title], index) => ({
    id,
    title,
    ptyId: `fixture-${id}-pty`,
    worktreeId: workspaceId,
    customTitle: null,
    color: null,
    sortOrder: index,
    createdAt: index,
    launchAgent: 'claude'
  }))
}

export function stubBotHomeChatName(sessionId: string): void {
  const name: AgentSessionConversationName = {
    sessionId,
    conversationName: BOT_HOME_NAME,
    conversationNameSource: 'user',
    forkedFrom: null
  }
  const names = new Map([[sessionId, name]])
  Object.assign(getStructuredAgentSessionStatusFeed({ kind: 'local' }), {
    getNamingSnapshot: () => names,
    getNamingRevision: () => 1,
    activate: () => () => {},
    subscribeSession: () => () => {}
  })
}
