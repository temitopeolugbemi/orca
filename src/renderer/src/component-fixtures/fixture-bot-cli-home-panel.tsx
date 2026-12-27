import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { BotChatMoreButton } from '@/components/bots/BotChatRowMenu'
import { BotChatStatusSlot } from '@/components/bots/BotChatOriginIcon'
import type { Bot } from '../../../shared/bot-types'
import type { BotActivity } from '../../../shared/bots/bot-activity-model'
import { defineFixture } from './component-fixture'
import { BotPanelFrame, botPanelPage, fixtureCos, stubBotPanel } from './fixture-bot-panel'
import {
  CLI_HOME_SESSION_ID,
  fixtureCliHomeRows,
  fixtureCliTerminalTabs
} from './fixture-bot-cli-home'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'

const bot: Bot = {
  ...fixtureCos,
  name: 'Bot builder',
  home: { kind: 'cli', sessionId: CLI_HOME_SESSION_ID }
}
const rows = fixtureCliHomeRows(bot.chatSessionId!)
export const fixtureEmptyBotActivity: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [],
  waits: [],
  upNext: { state: { running: false, seenAt: 1 }, items: [] }
}

function setup(): void {
  stubBotPanel(fixtureEmptyBotActivity, bot, rows)()
  const call = window.api.runtime.call
  Reflect.set(window.api.runtime, 'call', async (request: Parameters<typeof call>[0]) =>
    request.method === 'pairedServerAsks.list' ? { ok: true, result: { cards: [] } } : call(request)
  )
}

export const cliHomeChatsFixture = defineFixture({
  width: 350,
  store: {
    ...botPanelPage(true, null),
    rightSidebarTab: 'bot-chats',
    tabsByWorktree: {
      [folderWorkspaceKey(bot.folderWorkspaceId)]: fixtureCliTerminalTabs(
        folderWorkspaceKey(bot.folderWorkspaceId)
      )
    }
  },
  setup,
  render: () => <BotPanelFrame />
})

export const cliHomeMenuFixture = defineFixture({
  width: 350,
  setup,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="group/bot-chat flex items-center gap-2 bg-sidebar p-3">
        <BotChatStatusSlot chat={rows[1]!} />
        <span className="flex-1 text-sm">{rows[1]!.title}</span>
        <BotChatMoreButton bot={bot} chat={rows[1]!} onOpen={() => {}} />
      </div>
    </ConfirmationDialogProvider>
  ),
  interact: (frame) => {
    frame
      .querySelector<HTMLButtonElement>('button[aria-label="Chat actions"]')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  }
})
