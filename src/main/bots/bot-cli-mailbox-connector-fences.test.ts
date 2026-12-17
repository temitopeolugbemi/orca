// @orca-isolated-worker -- Connector deliveries use the real CLI mailbox authorization and outbox.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { botCliConnectorFixture } from './bot-cli-connector.test-fixture'
import { settled } from './bot-cli-mailbox.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { PTY_ID } from './bot-cli-input.test-fixture'
import { reserveBotCliSessionLease, proveBotCliSessionLease } from './bot-cli-session-lease'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { botCliMailboxServer } from './bot-cli-mailbox-mcp'

let fixture: Awaited<ReturnType<typeof botCliConnectorFixture>>
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliConnectorFixture()
})
afterEach(async () => {
  await fixture?.close()
})

it('refuses an unread Slack delivery without filling or posting it', async () => {
  const id = await fixture.deliver()
  expect(await settled(fixture.reply(id, 'Unread'))).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('bot_cli_delivery_not_read') }]
  })
  await fixture.flush()
  expect((await fixture.rows()).some((row) => row.fill)).toBe(false)
  expect(fixture.posted).toEqual([])
})

it('refuses a Slack delivery routed to another bot CLI session', async () => {
  const other = await fixture.otherCli()
  const reserved = await reserveBotCliSessionLease(fixture.store, other, 'fixture')
  await proveBotCliSessionLease(fixture.store, reserved, process.pid)
  await fixture.runtime.bots.setHomeSession(fixture.bot.id, {
    kind: 'cli',
    sessionId: other.sessionId
  })
  const id = await fixture.deliver()
  expect(await settled(fixture.read(id))).toMatchObject({ isError: true })
  expect(await settled(fixture.reply(id, 'Other session'))).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_delivery_not_addressed' }]
  })
  await fixture.flush()
  expect(fixture.posted).toEqual([])
})

it('refuses Slack replies after the CLI grant changes', async () => {
  const id = await fixture.deliver()
  expect((await settled(fixture.read(id))).isError).not.toBe(true)
  fixture.setCaller({ ...fixture.identity, grantKey: 'pty:other-cli:revoked' })
  expect(await settled(fixture.reply(id, 'Revoked'))).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_identity_required' }]
  })
  await fixture.flush()
  expect((await fixture.rows())[0]?.fill).toBeUndefined()
  expect(fixture.posted).toEqual([])
})

it('refuses Slack replies after the CLI writer lease changes', async () => {
  const id = await fixture.deliver()
  expect((await settled(fixture.read(id))).isError).not.toBe(true)
  const record = fixture.store.requireWritableRecord(fixture.sessionId)
  await settled(
    fixture.store.evictProvenDeadOwner({
      sessionId: fixture.sessionId,
      expectedFence: record.lease.runtimeFence,
      probe: { outcome: 'exit-observed' },
      now: 1_800_000_000_000
    })
  )
  expect((await settled(fixture.reply(id, 'Ended lease'))).isError).toBe(true)
  await fixture.flush()
  expect(fixture.posted.filter((event) => event.outcome === 'answered')).toEqual([])
})

it('rechecks the CLI grant after waiting for the actual outbox writer lane', async () => {
  const id = await fixture.deliver()
  expect((await settled(fixture.read(id))).isError).not.toBe(true)
  const release = Promise.withResolvers<void>()
  const readRows = Promise.withResolvers<void>()
  const blocked = fixture.host.deps.journalDatabase.serialize(
    'journal.connector-replies',
    () => release.promise
  )
  let granted = true
  let checks = 0
  const server = botCliMailboxServer(fixture.runtime, () => {
    if (++checks === 3) {
      readRows.resolve()
    }
    return granted ? fixture.identity : null
  })
  const client = new Client({ name: 'waiting-cli-reply', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  const replying = settled(
    client.callTool({
      name: 'reply_message',
      arguments: { messageId: id, body: 'Revoked while queued' }
    })
  )
  try {
    await readRows.promise
    granted = false
    release.resolve()
    expect(await replying).toMatchObject({
      isError: true,
      content: [{ text: 'bot_cli_identity_required' }]
    })
    await fixture.flush()
    expect((await fixture.rows())[0]?.fill).toBeUndefined()
    expect(fixture.posted).toEqual([])
  } finally {
    release.resolve()
    await blocked
    await replying
    await client.close()
    await server.close()
  }
})
