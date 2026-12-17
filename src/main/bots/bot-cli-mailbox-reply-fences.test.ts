// @orca-isolated-worker -- Real MCP replies with grant and lease changes at asynchronous boundaries.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { botCliMailboxFixture, settled } from './bot-cli-mailbox.test-fixture'
import { botCliMailboxServer } from './bot-cli-mailbox-mcp'
import { homeAsk } from './bot-home-senders.test-fixture'
import { PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import * as recipients from '../runtime/rpc/methods/orchestration/messaging/session-recipient'
import * as outcomes from '../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import * as sessions from '../runtime/rpc/orchestration/callers/orchestration-session-caller'
import * as receipts from '../runtime/rpc/methods/orchestration/messaging/mailbox-message-receipt'
import * as daemon from './bot-cli-session-tools'
import { ORCHESTRATION_CHECK_METHODS } from '../runtime/rpc/methods/orchestration/messaging/check-methods'
import { proveBotCliSessionLease } from './bot-cli-session-lease'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { getQuestionTaker } from '../runtime/orchestration/db/messages/mail-taker'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../shared/orchestration/orchestration-runtime-capabilities'

let fixture: Awaited<ReturnType<typeof botCliMailboxFixture>>
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliMailboxFixture()
  vi.useFakeTimers({ fakeNodeBuiltins: true })
  const asker = await fixture.otherCli('term_requester')
  const livePane = fixture.runtime.getLiveTerminalPaneKey.bind(fixture.runtime)
  vi.spyOn(fixture.runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
    handle === 'term_requester' ? asker.cli!.paneKey : livePane(handle)
  )
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fixture?.close()
})

const reply = (id = 'msg_home_ask') => settled(fixture.reply(id, '7'))
const replies = () =>
  fixture.db.getAllMessagesForHandle('term_requester').filter((row) => row.reply_to !== null)

async function readAsk() {
  await homeAsk(fixture)
  expect((await settled(fixture.read('msg_home_ask'))).isError).not.toBe(true)
}

it('keeps successful CLI mail reads across MCP connections for the same grant', async () => {
  await readAsk()
  const server = botCliMailboxServer(fixture.runtime, () => fixture.identity)
  const client = new Client({ name: 'second-mailbox-connection', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    const result = await settled(
      client.callTool({
        name: 'reply_message',
        arguments: { messageId: 'msg_home_ask', body: '7' }
      })
    )
    expect(result.isError, JSON.stringify(result)).not.toBe(true)
    expect(replies()).toHaveLength(1)
  } finally {
    await client.close()
    await server.close()
  }
})

it('answers ordinary mail read by a terminal check without an MCP receipt', async () => {
  const message = fixture.db.insertMessage({
    from: 'term_requester',
    to: TERMINAL_HANDLE,
    subject: 'Direct mail',
    type: 'status',
    body: 'Please confirm receipt',
    deliveryContract: 'current_delivery'
  })
  const check = ORCHESTRATION_CHECK_METHODS[0]!
  const read = await settled(
    check.handler(check.params.parse({ terminal: TERMINAL_HANDLE }), { runtime: fixture.runtime })
  )
  expect(read).toMatchObject({ count: 1, messages: [{ id: message.id }] })
  expect(fixture.db.getMessageById(message.id)?.read).toBe(1)
  expect(getQuestionTaker(fixture.db, message.id)).toBeNull()
  expect((await reply(message.id)).isError).not.toBe(true)
  expect(replies()).toMatchObject([{ reply_to: message.id, body: '7' }])
})

it('answers a question read by this CLI session through orchestration check', async () => {
  await homeAsk(fixture)
  const dispatcher = new RpcDispatcher({
    runtime: fixture.runtime,
    methods: ORCHESTRATION_CHECK_METHODS
  })
  const read = await settled(
    dispatcher.dispatch(
      {
        id: 'cli-check',
        authToken: '',
        method: 'orchestration.check',
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
        params: { terminal: TERMINAL_HANDLE },
        orchestrationCompatibilityEvidence: { agentSessionId: fixture.sessionId }
      },
      { caller: { kind: 'local-cli' }, callerScope: { kind: 'owner' } }
    )
  )
  expect(read, JSON.stringify(read)).toMatchObject({ ok: true, result: { count: 1 } })
  expect(getQuestionTaker(fixture.db, 'msg_home_ask')).toBe(`session:${fixture.sessionId}`)
  expect((await reply()).isError).not.toBe(true)
  expect(replies()).toHaveLength(1)
})

it('refuses a question taken by a terminal reader instead of this CLI session', async () => {
  await homeAsk(fixture)
  const check = ORCHESTRATION_CHECK_METHODS[0]!
  await settled(
    check.handler(check.params.parse({ terminal: TERMINAL_HANDLE }), { runtime: fixture.runtime })
  )
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
  expect(getQuestionTaker(fixture.db, 'msg_home_ask')).toBe(`terminal:${TERMINAL_HANDLE}`)
  expect(await reply()).toMatchObject({
    isError: true,
    content: [
      { text: 'bot_cli_delivery_not_read: Read this message with mcp__orca__read_message first.' }
    ]
  })
  expect(replies()).toEqual([])
})

it('answers mail when the MCP read fails after consuming it', async () => {
  await homeAsk(fixture)
  const report = vi
    .spyOn(receipts, 'withReportItems')
    .mockRejectedValueOnce(new Error('fixture receipt unavailable'))
  try {
    expect(await settled(fixture.read('msg_home_ask'))).toMatchObject({
      isError: true,
      content: [{ text: 'fixture receipt unavailable' }]
    })
  } finally {
    report.mockRestore()
  }
  expect(fixture.db.getMessageById('msg_home_ask')?.read).toBe(1)
  expect((await reply()).isError).not.toBe(true)
  expect(replies()).toHaveLength(1)
})

it('replies after a runtime restart to mail read before the restart', async () => {
  await readAsk()
  const restarted = await fixture.restart()
  vi.spyOn(restarted.runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
    fixture.runtime.getLiveTerminalPaneKey(handle)
  )
  expect(restarted.runtime).not.toBe(fixture.runtime)
  expect(await settled(restarted.read('msg_home_ask'))).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_delivery_already_checked' }]
  })
  const answer = await settled(restarted.reply('msg_home_ask', '7'))
  expect(answer.isError, JSON.stringify(answer)).not.toBe(true)
  expect(replies()).toHaveLength(1)
  expect(fixture.db.getBotRequestOutcome('msg_home_ask')).toBe('answered')
})

it('revalidates every captured CLI caller field after the session read awaits', async () => {
  await readAsk()
  const readStatus = daemon.readBotCliDaemonStatus
  for (const changed of [
    { botId: 'other-bot' },
    { sessionId: fixture.chatId },
    { grantKey: 'pty:other-bot-cli-pty:other-spawn' },
    { daemonInstance: 'other-daemon' }
  ]) {
    fixture.setCaller(fixture.identity)
    vi.spyOn(daemon, 'readBotCliDaemonStatus').mockImplementationOnce(async (record) => {
      fixture.setCaller({ ...fixture.identity, ...changed })
      return readStatus(record)
    })
    expect(await reply()).toMatchObject({
      isError: true,
      content: [{ text: 'bot_cli_identity_required' }]
    })
  }
  expect(replies()).toEqual([])
})

it('revalidates a revoked CLI grant after reply recipient routing awaits', async () => {
  await readAsk()
  const resolve = recipients.resolveTerminalAgentRecipient
  vi.spyOn(recipients, 'resolveTerminalAgentRecipient').mockImplementationOnce(
    async (recipient) => {
      const result = await resolve(recipient)
      fixture.setCaller(null)
      return result
    }
  )
  expect(await reply()).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_identity_required' }]
  })
  expect(replies()).toEqual([])
  expect(fixture.db.getBotRequestOutcome('msg_home_ask')).toBeNull()
})

it('revalidates a revoked CLI grant before the answer transaction commits', async () => {
  await readAsk()
  const answerTurn = outcomes.groupAnswerTurn
  vi.spyOn(outcomes, 'groupAnswerTurn').mockImplementationOnce(async (...args) => {
    const result = await answerTurn(...args)
    fixture.setCaller(null)
    return result
  })
  expect(await reply()).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_identity_required' }]
  })
  expect(replies()).toEqual([])
  expect(fixture.db.getBotRequestOutcome('msg_home_ask')).toBeNull()
})

it('refuses a CLI session that ends while its reply identity is read', async () => {
  await readAsk()
  const readSession = sessions.readActingSessionRecord
  vi.spyOn(sessions, 'readActingSessionRecord').mockImplementationOnce(async (...args) => {
    const observed = await readSession(...args)
    await fixture.store.updateRecord(fixture.sessionId, {
      kind: 'cli-ended',
      ptyId: PTY_ID,
      now: Date.now()
    })
    return observed
  })
  expect(await reply()).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_identity_required' }]
  })
  expect(replies()).toEqual([])
})

it('fences a reply when the same CLI process acquires a newer writer lease', async () => {
  await readAsk()
  const readSession = sessions.readActingSessionRecord
  vi.spyOn(sessions, 'readActingSessionRecord').mockImplementationOnce(async (...args) => {
    const observed = await readSession(...args)
    const record = observed.record
    const released = await fixture.store.evictProvenDeadOwner({
      sessionId: fixture.sessionId,
      expectedFence: record.lease.runtimeFence,
      probe: { outcome: 'exit-observed' },
      now: Date.now()
    })
    const { record: reserved } = await fixture.store.reserveOwner({
      sessionId: fixture.sessionId,
      location: record.location,
      provider: record.provider,
      accountHome: record.accountHome,
      expectedFence: released.lease.runtimeFence,
      spawnToken: record.lease.ownerProcess!.spawnToken,
      claimKeyId: 'reply-fence-fixture',
      handoffOperationId: null,
      probe: { outcome: 'reservation-unused' },
      operation: {
        callerKey: 'reply-fence-fixture',
        operationId: mintAgentSessionOperationId(Date.now()),
        fingerprint: 'reply-fence'
      },
      now: Date.now()
    })
    await proveBotCliSessionLease(fixture.store, reserved, process.pid)
    expect(reserved.lease.runtimeFence).toBeGreaterThan(record.lease.runtimeFence)
    return observed
  })
  expect(await reply()).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_identity_required' }]
  })
  expect(replies()).toEqual([])
})

it('refuses a CLI reply when the writer lease becomes indeterminate', async () => {
  await readAsk()
  const readSession = sessions.readActingSessionRecord
  vi.spyOn(sessions, 'readActingSessionRecord').mockImplementationOnce(async (...args) => {
    const observed = await readSession(...args)
    await fixture.store.updateRecord(fixture.sessionId, {
      kind: 'cli-reconcile',
      reconciliation: {
        expected: observed.record,
        probe: { outcome: 'indeterminate', reason: 'fixture process unavailable' },
        now: Date.now(),
        leaseTtlMs: 30_000
      }
    })
    return observed
  })
  expect(await reply()).toMatchObject({
    isError: true,
    content: [{ text: 'bot_cli_identity_required' }]
  })
  expect(replies()).toEqual([])
})
