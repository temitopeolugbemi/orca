import type { Bot } from '../../../../shared/bot-types'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { desktopBotHome } from './desktop-bot-home'
import { useBotCliHomePaneKey } from './use-bot-cli-home-pane-key'

export function useBotHomePaneKey(bot: Bot | null): string | null {
  const cliPane = useBotCliHomePaneKey(bot)
  const home = bot ? desktopBotHome(bot) : null
  return home?.kind === 'chat' ? chatPaneKey(home.sessionId) : (cliPane ?? null)
}
