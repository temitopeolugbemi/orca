// @orca-isolated-worker -- Real MCP calls, bot mail admission and orchestration reply handlers.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliMailboxFixture, settled } from './bot-cli-mailbox.test-fixture'
import { homeAsk, homeConnector } from './bot-home-senders.test-fixture'
import { TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import * as daemon from './bot-cli-session-tools'

let fixture: Awaited<ReturnType<typeof botCliMailboxFixture>>
beforeEach(async () => {
  fixture = await botCliMailboxFixture()
  const asker = await fixture.otherCli('term_requester')
  const livePane = fixture.runtime.getLiveTerminalPaneKey.bind(fixture.runtime)
  vi.spyOn(fixture.runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
    handle === 'term_requester' ? asker.cli!.paneKey : livePane(handle)
  )
})
afterEach(async () => {
  await fixture?.close()
})

const reply = (id = 'msg_home_ask', body = '7') => settled(fixture.reply(id, body))
const replies = () =>
  fixture.db.getAllMessagesForHandle('term_requester').filter((row) => row.reply_to !== null)

async function readAsk() {
  await homeAsk(fixture)
  expect((await settled(fixture.read('msg_home_ask'))).isError).not.toBe(true)
}

it('offers exactly the single-message read and reply tools with strict reply arguments', async () => {
  const { tools } = await fixture.client.listTools()
  expect(tools.map((tool) => tool.name)).toEqual(['read_message', 'reply_message'])
  expect(tools[1]).toEqual({
    name: 'reply_message',
    description:
      'Reply to one message this bot CLI session has read. Approval is required in Ask mode.',
    inputSchema: {
      type: 'object',
      properties: {
        messageId: { type: 'string', minLength: 1, maxLength: 256 },
        body: { type: 'string', minLength: 1 }
      },
      required: ['messageId', 'body'],
      additionalProperties: false
    }
  })
})

it('replies to read agent mail as the verified CLI session with the existing answer payload', async () => {
  await readAsk()
  const answer = await reply()
  expect(answer.isError, JSON.stringify(answer)).not.toBe(true)
  expect(replies()).toHaveLength(1)
  expect(replies()[0]).toMatchObject({
    from_handle: `orca_session_id:${fixture.sessionId}`,
    to_handle: 'term_requester',
    body: '7',
    reply_to: 'msg_home_ask',
    thread_id: 'msg_home_ask',
    subject: 'Re: ask delivery'
  })
  expect(JSON.parse(replies()[0]!.payload!)).toEqual({
    requestId: 'msg_home_ask',
    botAnswer: {
      from: 'Reviewer',
      answers: 'your question',
      next: "Your owner already sees this answer on its card, so don't repeat, quote or summarize it. Finish the job with it. Write only what the card doesn't say: what you do next with it, or where it conflicts with your own work, in one line; with nothing new, just do the next step."
    }
  })
  expect(fixture.db.getBotRequestOutcome('msg_home_ask')).toBe('answered')
})

it('refuses replying before this CLI session reads the named message', async () => {
  await homeAsk(fixture)
  expect(await reply()).toMatchObject({
    isError: true,
    content: [
      { text: 'bot_cli_delivery_not_read: Read this message with mcp__orca__read_message first.' }
    ]
  })
  expect(replies()).toEqual([])
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(0)
})

it('preserves the existing refusal to answer informational bot mail', async () => {
  await homeAsk(fixture, 'status')
  expect((await settled(fixture.read('msg_home_ask'))).isError).not.toBe(true)
  expect(await reply()).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('there is nothing to answer and nothing was sent') }]
  })
  expect(replies()).toEqual([])
  expect(fixture.db.getBotRequestOutcome('msg_home_ask')).toBeNull()
})

it('does not authorize another message when one CLI mail read succeeds', async () => {
  await readAsk()
  await homeAsk(fixture, 'question', 'msg_other_ask')
  expect((await reply('msg_other_ask')).isError).toBe(true)
  expect(replies()).toEqual([])
  expect(fixture.db.getMessageById('msg_other_ask')?.read).toBe(0)
})

it('refuses another bot CLI sessions mail at the reply tool', async () => {
  const other = await fixture.otherCli()
  const message = fixture.db.insertMessage({
    from: 'term_requester',
    to: other.cli!.terminal,
    subject: 'Other bot CLI mail',
    type: 'question',
    body: 'Private question',
    deliveryContract: 'current_delivery'
  })
  expect(await reply(message.id)).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_delivery_not_addressed' }]
  })
  expect(replies()).toEqual([])
})

it('refuses legacy and absent deliveries at the reply tool', async () => {
  const message = fixture.db.insertMessage({
    from: 'term_requester',
    to: TERMINAL_HANDLE,
    subject: 'Legacy mail',
    type: 'question',
    body: 'Legacy question',
    deliveryContract: 'legacy_direct'
  })
  for (const id of [message.id, 'msg_absent']) {
    expect(await reply(id)).toMatchObject({
      isError: true,
      content: [{ text: 'bot_cli_delivery_not_addressed' }]
    })
  }
  expect(replies()).toEqual([])
})

it('rejects broader or malformed reply arguments and other tool names before sending', async () => {
  await readAsk()
  for (const extra of [
    { to: 'term_other_bot_cli' },
    { recipient: 'term_other_bot_cli' },
    { sessionId: fixture.chatId },
    { from: 'term_forged' },
    { run: 'run_forged' },
    { on: 'other-host' },
    { command: 'orca bot reply' },
    { peek: true },
    { messageId: '' },
    { messageId: 'x'.repeat(257) },
    { body: '' },
    { body: 7 }
  ]) {
    expect(
      (
        await settled(
          fixture.client.callTool({
            name: 'reply_message',
            arguments: { messageId: 'msg_home_ask', body: '7', ...extra }
          })
        )
      ).isError
    ).toBe(true)
  }
  for (const name of ['reply', 'reply_all', 'mcp__orca__reply_message']) {
    expect(
      (
        await settled(
          fixture.client.callTool({
            name,
            arguments: { messageId: 'msg_home_ask', body: '7' }
          })
        )
      ).isError
    ).toBe(true)
  }
  expect(replies()).toEqual([])
})

it('refuses revoked and non-CLI identities after a successful mail read', async () => {
  await readAsk()
  for (const caller of [null, { ...fixture.identity, sessionId: fixture.chatId }]) {
    fixture.setCaller(caller)
    expect(await reply()).toMatchObject({
      isError: true,
      content: [{ text: 'bot_cli_identity_required' }]
    })
  }
  expect(replies()).toEqual([])
})

it('refuses changed bot grant and daemon identity at the reply tool', async () => {
  await readAsk()
  for (const changed of [
    { botId: 'other-bot' },
    { grantKey: 'pty:other-bot-cli-pty:other-spawn' },
    { daemonInstance: 'other-daemon' }
  ]) {
    fixture.setCaller({ ...fixture.identity, ...changed })
    expect(await reply()).toMatchObject({
      isError: true,
      content: [{ text: 'bot_cli_identity_required' }]
    })
  }
  expect(replies()).toEqual([])
})

it('revalidates the CLI grant after asynchronous session reconciliation', async () => {
  await readAsk()
  const readStatus = daemon.readBotCliDaemonStatus
  vi.spyOn(daemon, 'readBotCliDaemonStatus').mockImplementationOnce(async (record) => {
    fixture.setCaller(null)
    return readStatus(record)
  })
  expect(await reply()).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_identity_required' }]
  })
  expect(replies()).toEqual([])
})

it('refuses replies when the CLI lease moves after the mail read', async () => {
  await readAsk()
  const record = fixture.store.requireWritableRecord(fixture.sessionId)
  await fixture.store.evictProvenDeadOwner({
    sessionId: fixture.sessionId,
    expectedFence: record.lease.runtimeFence,
    probe: { outcome: 'exit-observed' },
    now: Date.now()
  })
  expect((await reply()).isError).toBe(true)
  expect(replies()).toEqual([])
})

it('refuses connector Home mail instead of bypassing the connector reply handler', async () => {
  const connector = homeConnector(fixture)
  expect(await connector.start()).toMatchObject({ initial: { outcome: 'accepted' } })
  const [message] = fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)
  expect((await settled(fixture.read(message!.id))).isError).not.toBe(true)
  expect(await reply(message!.id)).toMatchObject({
    isError: true,
    content: [
      {
        text: 'bot_cli_connector_reply_unavailable: connector.reply does not allow replies from a bot Home conversation.'
      }
    ]
  })
  expect(fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)).toHaveLength(1)
  expect(replies()).toEqual([])
})
