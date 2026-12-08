// @orca-isolated-worker -- Real MCP protocol, mailbox and CLI journals.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { botCliMailboxFixture } from './bot-cli-mailbox.test-fixture'
import { homeAsk, homeAutomation } from './bot-home-senders.test-fixture'
import { getQuestionTaker } from '../runtime/orchestration/db/messages/mail-taker'
import { botCliJournalReads } from './bot-cli-turn-journal'
import { TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { PERMISSION_SCREEN } from './bot-cli-input-screen.test-fixture'

let fixture: Awaited<ReturnType<typeof botCliMailboxFixture>>
beforeEach(async () => {
  fixture = await botCliMailboxFixture()
})
afterEach(async () => {
  await fixture?.close()
})

async function fingerprints() {
  const reads = await botCliJournalReads(
    fixture.host,
    fixture.store.requireWritableRecord(fixture.sessionId)
  )
  return reads.sendFingerprints()
}

it('offers only the single message read tool on the bot CLI MCP server', async () => {
  expect(
    (await fixture.client.listTools()).tools.filter((tool) => tool.name !== 'reply_message')
  ).toEqual([
    {
      name: 'read_message',
      description: 'Read one message addressed to this bot CLI session and record its check once.',
      inputSchema: {
        type: 'object',
        properties: { messageId: { type: 'string', minLength: 1, maxLength: 256 } },
        required: ['messageId'],
        additionalProperties: false
      }
    }
  ])
})

it('reads its own CLI delivery and records the shell check receipt once', async () => {
  await homeAsk(fixture)
  const other = fixture.message()
  const before = await fingerprints()
  const answer = await fixture.read('msg_home_ask')
  expect(answer.isError).not.toBe(true)
  const text = Array.isArray(answer.content) ? answer.content[0] : undefined
  expect(text).toMatchObject({ type: 'text' })
  expect(JSON.parse(text && 'text' in text ? String(text.text) : '')).toMatchObject({
    count: 1,
    messages: [{ id: 'msg_home_ask', body: 'Which revision?', to_handle: TERMINAL_HANDLE }]
  })
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
  expect(fixture.db.getMessageById(other.id)?.read).toBe(0)
  expect(getQuestionTaker(fixture.db, 'msg_home_ask')).toBe(`session:${fixture.sessionId}`)
  expect(await fingerprints()).toHaveLength(before.length + 1)
  const recorded = await fingerprints()
  expect(await fixture.read('msg_home_ask')).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'bot_cli_delivery_already_checked' }]
  })
  expect(await fingerprints()).toEqual(recorded)
})

it('refuses another bot CLI sessions delivery without reading or recording it', async () => {
  const other = await fixture.otherCli()
  const message = fixture.db.insertMessage({
    from: 'term_fixture_sender',
    to: other.cli!.terminal,
    subject: 'Other CLI delivery',
    body: 'For the other bot CLI session',
    type: 'status',
    deliveryContract: 'current_delivery'
  })
  const before = await fingerprints()
  expect(await fixture.read(message.id)).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'bot_cli_delivery_not_addressed' }]
  })
  expect(fixture.db.getMessageById(message.id)?.read).toBe(0)
  expect(await fingerprints()).toEqual(before)
})

it('refuses mailbox tool callers without a bot CLI session identity', async () => {
  const message = fixture.message()
  const before = await fingerprints()
  fixture.setCaller(null)
  expect(await fixture.read(message.id)).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'bot_cli_identity_required' }]
  })
  fixture.setCaller({ ...fixture.identity, sessionId: fixture.chatId })
  expect(await fixture.read(message.id)).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'bot_cli_identity_required' }]
  })
  expect(fixture.db.getMessageById(message.id)?.read).toBe(0)
  expect(await fingerprints()).toEqual(before)
})

it('refuses a mismatched bot or PTY grant before a mailbox check', async () => {
  const message = fixture.message()
  const before = await fingerprints()
  for (const changed of [
    { botId: 'other-bot' },
    { grantKey: 'pty:other-bot-cli-pty:other-spawn' },
    { daemonInstance: 'other-daemon' }
  ]) {
    fixture.setCaller({ ...fixture.identity, ...changed })
    expect(await fixture.read(message.id)).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: 'bot_cli_identity_required' }]
    })
  }
  expect(fixture.db.getMessageById(message.id)?.read).toBe(0)
  expect(await fingerprints()).toEqual(before)
})

it('refuses broader mailbox tool arguments and other tool names', async () => {
  const message = fixture.message()
  const before = await fingerprints()
  for (const args of [
    { messageId: message.id, sessionId: fixture.chatId },
    { messageId: message.id, terminal: 'term_other_bot_cli' },
    { messageId: message.id, peek: true },
    { messageId: message.id, command: 'orca orchestration check' }
  ]) {
    expect((await fixture.client.callTool({ name: 'read_message', arguments: args })).isError).toBe(
      true
    )
  }
  expect(
    (await fixture.client.callTool({ name: 'check', arguments: { messageId: message.id } })).isError
  ).toBe(true)
  expect(fixture.db.getMessageById(message.id)?.read).toBe(0)
  expect(await fingerprints()).toEqual(before)
})

it('allows only one concurrent tool check of a CLI message', async () => {
  await homeAsk(fixture)
  const before = await fingerprints()
  const answers = await Promise.all([fixture.read('msg_home_ask'), fixture.read('msg_home_ask')])
  expect(answers.filter((answer) => answer.isError !== true)).toHaveLength(1)
  expect(answers.filter((answer) => answer.isError === true)).toHaveLength(1)
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
  expect(await fingerprints()).toHaveLength(before.length + 1)
})

it('refuses a repeat tool check in a later turn before recording it again', async () => {
  await fixture.screen(PERMISSION_SCREEN)
  await homeAsk(fixture)
  expect((await fixture.read('msg_home_ask')).isError).not.toBe(true)
  fixture.prompt()
  const before = await fingerprints()
  expect(await fixture.read('msg_home_ask')).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'bot_cli_delivery_already_checked' }]
  })
  expect(await fingerprints()).toEqual(before)
})

it('keeps chat Home delivery independent of the CLI read tool', async () => {
  await fixture.home('chat')
  await expect(homeAutomation(fixture)).resolves.toMatchObject({ sessionId: fixture.chatId })
  const journal = (await fixture.host.conversation(fixture.chatId)).journal
  const window = await journal.reads.operationWindow({ latestTurns: 8 })
  const bodies = [
    ...window.snapshot.items.flatMap((row) => (row.body.kind === 'message' ? [row.body] : [])),
    ...(await journal.queuedMessages.list()).map((row) => row.body)
  ]
  expect(
    bodies.some((body) =>
      body.blocks.some((block) => block.type === 'text' && block.text === 'automation delivery')
    )
  ).toBe(true)
  await homeAsk(fixture)
  const row = fixture.db.getMessageById('msg_home_ask')!
  expect(row.to_handle).toBe(`orca_session_id:${fixture.chatId}`)
  const before = { ...row }
  expect(await fixture.read(row.id)).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'bot_cli_delivery_not_addressed' }]
  })
  expect(fixture.db.getMessageById(row.id)).toEqual(before)
  expect(fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)).toEqual([])
  expect(fixture.write.mock.calls).toEqual([])
})

it('refuses legacy deliveries instead of granting a broader read capability', async () => {
  const message = fixture.db.insertMessage({
    from: 'term_fixture_sender',
    to: TERMINAL_HANDLE,
    subject: 'Legacy delivery',
    body: 'Legacy content',
    type: 'status',
    deliveryContract: 'legacy_direct'
  })
  const before = await fingerprints()
  expect(await fixture.read(message.id)).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'bot_cli_delivery_not_addressed' }]
  })
  expect(fixture.db.getMessageById(message.id)?.read).toBe(0)
  expect(await fingerprints()).toEqual(before)
})
