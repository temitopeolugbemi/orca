import type { BotChatTreeChat } from '../../../shared/bots/bot-chat-tree'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { fixtureChat } from './fixture-bot-panel'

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
    fixtureChat('cli-side', 'Review release notes', {
      kind: 'cli',
      sessionLive: true,
      paneKey: makePaneKey('cli-side-tab', '10000000-0000-4000-8000-000000000002'),
      lastActiveAt: now - 60_000
    }),
    fixtureChat('cli-ended', 'Check build logs', {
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
