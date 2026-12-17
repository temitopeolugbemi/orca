import { join } from 'node:path'
import { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { DeliveryReceipts } from '../external-conversations/external-conversation-delivery-receipts'
import { runtimeChatHost } from '../external-conversations/external-conversation-chat'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import { runtimeBotConversations } from './bot-conversations'
import type { botHomeFixture } from './bot-home.test-fixture'
import type { ConnectorAsker } from '../../shared/connector-asker-contract'
import { runtimeBotAutomationSessions } from './bot-automation-sessions'
import { sendToBot } from '../runtime/rpc/methods/orchestration/messaging/bot-request-send'
import { BotItemsStore } from './bot-items-store'
import { sendBotItemMail } from '../runtime/rpc/methods/bots-items-mail'

type Fixture = Awaited<ReturnType<typeof botHomeFixture>>
export const CONNECTOR_KEY = { source: 'slack', externalId: 'slack:T1:C1:1.2' } as const
export const ownerAsker: ConnectorAsker = {
  userId: 'UOWNER',
  role: 'owner',
  name: 'Owner',
  place: { kind: 'direct_message', id: 'C1' },
  text: 'connector delivery',
  context: []
}

export function homeConnector(fixture: Fixture) {
  let folder = { id: 'w1', externalConversations: [] as ExternalConversationLink[] }
  const store: ExternalConversationLinkStore & { getBots: () => readonly (typeof fixture.bot)[] } =
    {
      getBots: () => [fixture.bot],
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: () => folder,
      updateFolderWorkspace: (_id, changes) => {
        folder = { ...folder, ...changes }
      }
    }
  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => fixture.db),
    onWorkspaceRemoved: () => () => {},
    onAgentPaneChange: () => () => {},
    readHookRow: () => null
  })
  const host = {
    chat: runtimeChatHost(fixture.runtime),
    bots: runtimeBotConversations(fixture.runtime)
  }
  return {
    seam,
    store,
    host,
    start: (asker = ownerAsker, id = 'connector-first') =>
      seam.start(host, CONNECTOR_KEY, id, {
        target: { kind: 'bot-chat', botId: fixture.bot.id },
        agent: 'claude',
        prompt: asker.text,
        asker
      }),
    send: () =>
      seam.send(host, CONNECTOR_KEY, 'connector-next', {
        text: 'connector next',
        asker: { ...ownerAsker, text: 'connector next' }
      })
  }
}

export function homeAutomation(fixture: Fixture) {
  return runtimeBotAutomationSessions(fixture.runtime).sendToChat(
    fixture.bot,
    'owner',
    'automation delivery',
    {
      messageId: '1800000000000-000000000000000000000000000000a0',
      automationRun: {
        runId: 'run-home',
        trigger: 'manual',
        instructionsLength: 19,
        automation: {
          id: 'automation-home',
          name: 'Home schedule',
          enabled: true,
          nextRunAt: 0,
          updatedAt: 1,
          dtstart: 0,
          rrule: '',
          workspaceId: 'folder:w1'
        }
      }
    }
  )
}

export function homeAsk(
  fixture: Fixture,
  type: 'question' | 'status' = 'question',
  messageId = 'msg_home_ask'
) {
  return sendToBot(fixture.context, {
    from: 'term_requester',
    to: 'bot:Reviewer',
    sender: {
      address: 'term_requester',
      terminalHandle: 'term_requester',
      paneKey: null,
      orcaSessionId: null
    },
    params: { subject: 'ask delivery', body: 'Which revision?', type },
    routing: { run: undefined },
    messageId
  })
}

export async function homeMail(fixture: Fixture) {
  const items = BotItemsStore.open(join(fixture.root, 'items.sqlite'))
  try {
    const item = items.add(
      {
        ownerBotId: fixture.bot.id,
        chatId: 'gone-chat',
        source: { kind: 'home', title: 'Home Chat' },
        title: 'mail delivery',
        status: 'planned',
        links: []
      },
      { kind: 'bot', botId: fixture.bot.id, chatId: 'gone-chat' }
    )
    items.ownerComment(item.uid, 'Owner mail delivery', { kind: 'owner' })
    const owed = items
      .owedMail(0)
      .mails.find((mail) => mail.changes.some(({ event }) => event.actor.kind === 'owner'))!
    return await sendBotItemMail(fixture.runtime, owed)
  } finally {
    items.dispose()
  }
}
