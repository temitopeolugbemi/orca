import { expect, vi } from 'vitest'
import type { ConnectorConversation } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { dispatchDelivery, type SendDelivery } from '../connector-cloud/connector-deliveries'
import {
  ConnectorReplyOutbox,
  type ConnectorReplyEvent
} from '../connector-cloud/connector-reply-outbox'
import { installExternalConversations } from '../external-conversations/external-conversations-install'
import { botCliMailboxFixture, settled } from './bot-cli-mailbox.test-fixture'
import { homeConnector, ownerAsker, CONNECTOR_KEY } from './bot-home-senders.test-fixture'
import { botCliStoredDelivery } from './bot-cli-home-delivery'
import { TERMINAL_HANDLE } from './bot-cli-input.test-fixture'

export const ACCOUNT = 'cli-reply-owner'

export async function botCliConnectorFixture(options: { initialPrompt?: boolean } = {}) {
  const fixture = await botCliMailboxFixture(options)
  const connectors = homeConnector(fixture)
  const journal = fixture.store.connectorReplies()
  const posted: ConnectorReplyEvent[] = []
  let recoveries = 0
  const outbox = new ConnectorReplyOutbox(ACCOUNT, () => journal, {
    owed: () => {},
    wake: () => {
      void outbox.drain()
    },
    route: () => ({
      outbox: true,
      client: {
        push: (events) => posted.push(...events),
        post: async () => {
          throw new Error('Unexpected legacy cloud post')
        },
        hostName: () => 'fixture'
      }
    })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only these cloud methods are used; delivery, recovery and SQL stay real.
  const cloud = {
    repliesFilled: () => {
      recoveries++
      void outbox.drain()
    },
    cloudFeatures: () => new Set<string>(),
    orcaAccountName: () => 'Owner'
  } as unknown as ConnectorCloud
  vi.spyOn(fixture.runtime, 'getConnectorCloud').mockReturnValue(cloud)
  const installed = installExternalConversations(connectors.store, fixture.runtime)
  let seam = installed.current()!
  return {
    ...fixture,
    get bot() {
      return fixture.bot
    },
    journal,
    posted,
    outbox,
    get recoveries() {
      return recoveries
    },
    stopRecovery: () => seam.dispose('connectors_disabled'),
    async deliver(
      id = 'slack-one',
      conversation: ConnectorConversation = CONNECTOR_KEY,
      later: SendDelivery[] = []
    ) {
      const delivery = dispatchDelivery(
        seam,
        connectors.host,
        { runTrigger: async () => false },
        {
          kind: 'start',
          deliveryId: id,
          conversation,
          expiresAt: 1_800_000_000_000,
          placeId: Buffer.from(JSON.stringify(['bot-chat', fixture.bot.id])).toString('base64url'),
          agent: 'claude',
          prompt: ownerAsker.text,
          asker: ownerAsker
        },
        () => 60_000,
        later,
        ACCOUNT
      )
      expect(delivery).not.toBeNull()
      expect(await settled(delivery!.done)).toMatchObject({ outcome: 'accepted' })
      const terminal =
        fixture.store.getRecord(fixture.bot.home?.sessionId ?? fixture.sessionId)?.cli?.terminal ??
        TERMINAL_HANDLE
      const message = fixture.db
        .getAllMessagesForHandle(terminal)
        .find((row) => botCliStoredDelivery(row)?.connectorDelivery?.deliveryId === id)
      expect(message).toBeDefined()
      return message!.id
    },
    rows: () => settled(journal.read(fixture.sessionId)),
    flush: () => settled(outbox.drain()),
    async restartRecovery() {
      seam.dispose('connectors_disabled')
      seam = installExternalConversations(connectors.store, fixture.runtime).current()!
      await settled(journal.read(fixture.sessionId))
    },
    async close() {
      seam.dispose('connectors_disabled')
      connectors.seam.dispose('connectors_disabled')
      await settled(outbox.drain())
      outbox.retire()
      vi.restoreAllMocks()
      await fixture.close()
    }
  }
}
