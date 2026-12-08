// @orca-isolated-worker -- Authenticated relay with a retained bot CLI grant and real mailbox.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { botCliMailboxFixture } from './bot-cli-mailbox.test-fixture'
import { BotToolRelay } from './tool-relay/bot-tool-relay'
import { configureKeptToolGrants } from './tool-relay/kept-tool-grants'
import { call, json } from './tool-relay/bot-tool-relay.test-fixtures'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { homeAsk } from './bot-home-senders.test-fixture'

let fixture: Awaited<ReturnType<typeof botCliMailboxFixture>>
let relay: BotToolRelay
let origin: string
let sharedToken: string
const token = 'retained-bot-cli-mailbox-test-token'
const daemon = {
  getDaemonIdentity: () => ({ launchNonce: 'daemon-fixture' })
} as unknown as DaemonClient

beforeEach(async () => {
  fixture = await botCliMailboxFixture()
  configureKeptToolGrants({ bots: () => null, runtime: () => fixture.runtime })
  relay = new BotToolRelay(async () => {
    throw new Error('Mailbox reads must not use an upstream')
  })
  const shared = await relay.grant(fixture.bot.id, { bot: fixture.root })
  origin = shared.origin
  sharedToken = shared.token
  relay.kept.adopt(daemon, [
    {
      relayId: fixture.identity.grantKey,
      chatKey: fixture.sessionId,
      grants: [{ owner: fixture.bot.id, token, folders: { bot: fixture.root } }]
    }
  ])
})
afterEach(async () => {
  relay?.close()
  configureKeptToolGrants({ bots: () => null })
  await fixture?.close()
})

function request(method: string, bearer = token, params: unknown = {}) {
  return call(`${origin}/bot-cli-mailbox/mcp`, {
    headers: { ...json, authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'mailbox-call', method, params })
  })
}

it('serves the read tool through the existing authenticated Orca relay', async () => {
  const initialize = await request('initialize', token, {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'fixture', version: '1' }
  })
  expect(initialize.status).toBe(200)
  expect(JSON.parse(initialize.body).result.serverInfo.name).toBe('orca')
  const listing = await request('tools/list')
  expect(listing.status).toBe(200)
  expect(JSON.parse(listing.body).result.tools.map((tool: { name: string }) => tool.name)).toEqual([
    'read_message',
    'reply_message'
  ])
  await homeAsk(fixture)
  const read = await request('tools/call', token, {
    name: 'read_message',
    arguments: { messageId: 'msg_home_ask' }
  })
  expect(read.status).toBe(200)
  const answer = JSON.parse(read.body).result
  expect(answer.isError).not.toBe(true)
  expect(JSON.parse(answer.content[0].text)).toMatchObject({
    count: 1,
    messages: [{ id: 'msg_home_ask', body: 'Which revision?' }]
  })
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
})

it('refuses unbound and ended bot tokens at the mailbox HTTP endpoint', async () => {
  await homeAsk(fixture)
  const params = { name: 'read_message', arguments: { messageId: 'msg_home_ask' } }
  expect((await request('tools/call', sharedToken, params)).status).toBe(403)
  expect((await request('tools/call', 'not-issued', params)).status).toBe(401)
  relay.kept.keptEnded(daemon, fixture.identity.grantKey)
  expect((await request('tools/call', token, params)).status).toBe(401)
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(0)
})
