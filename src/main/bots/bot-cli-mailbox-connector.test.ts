// @orca-isolated-worker -- Real connector admission, MCP reads and replies, and durable outbox recovery.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliConnectorFixture, ACCOUNT } from './bot-cli-connector.test-fixture'
import { settled } from './bot-cli-mailbox.test-fixture'
import { CONNECTOR_KEY } from './bot-home-senders.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { PTY_ID } from './bot-cli-input.test-fixture'

let fixture: Awaited<ReturnType<typeof botCliConnectorFixture>>
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliConnectorFixture()
})
afterEach(async () => {
  await fixture?.close()
})

async function read(id: string) {
  expect((await settled(fixture.read(id))).isError).not.toBe(true)
}

it('posts one explicit Slack reply only to its delivery and refuses a second fill', async () => {
  const first = await fixture.deliver()
  const otherConversation = { ...CONNECTOR_KEY, externalId: 'slack:T1:C2:3.4' }
  const other = await fixture.deliver('slack-other', otherConversation)
  await read(first)
  await read(other)
  expect((await fixture.rows()).every((row) => !row.fill)).toBe(true)
  expect(fixture.posted).toEqual([])
  const body = 'Exact answer.\n\n```text\nKeep these words.\n```\nNO_REPLY'
  expect((await settled(fixture.reply(first, body))).isError).not.toBe(true)
  await settled(vi.waitFor(() => expect(fixture.posted).toHaveLength(1)))
  expect(fixture.posted).toEqual([
    {
      kind: 'reply',
      conversation: CONNECTOR_KEY,
      deliveryIds: ['slack-one'],
      answerDeliveryId: 'slack-one',
      outcome: 'answered',
      prose: body
    }
  ])
  expect(await fixture.rows()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        deliveryId: 'slack-one',
        fill: expect.objectContaining({ outcome: 'answered', prose: body })
      }),
      expect.objectContaining({ deliveryId: 'slack-other', conversation: otherConversation })
    ])
  )
  expect(
    (await fixture.rows()).find((row) => row.deliveryId === 'slack-other')?.fill
  ).toBeUndefined()
  expect(await settled(fixture.reply(first, 'Duplicate'))).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining('bot_cli_delivery_already_replied') }]
  })
  await settled(fixture.outbox.accepted(fixture.posted))
  expect(await fixture.rows()).toHaveLength(1)
  expect((await settled(fixture.reply(first, 'Duplicate after cloud acceptance'))).isError).toBe(
    true
  )
  await fixture.flush()
  expect(fixture.posted).toHaveLength(1)
})

it('keeps Slack reply text beyond the status preview and uses the existing UTF-8 cap note', async () => {
  const first = await fixture.deliver()
  await read(first)
  const body = '🙂'.repeat(10_000)
  expect((await settled(fixture.reply(first, body))).isError).not.toBe(true)
  await fixture.flush()
  expect(fixture.posted).toHaveLength(1)
  expect(fixture.posted[0]?.prose).toBe(
    `${'🙂'.repeat(8178)}\n\n_… cut short here. The full answer is in Orca._`
  )
  expect(Buffer.byteLength(fixture.posted[0]!.prose!)).toBeLessThanOrEqual(32 * 1024)
  expect(fixture.posted[0]!.prose!.length).toBeGreaterThan(8_000)
  expect((await fixture.rows())[0]?.fill?.prose).toBe(fixture.posted[0]?.prose)
})

it('refuses each non-Slack connector by name without posting', async () => {
  for (const source of ['github', 'linear', 'discord'] as const) {
    const id = await fixture.deliver(source, { source, externalId: `${source}:delivery` })
    await read(id)
    expect(await settled(fixture.reply(id, 'Unavailable answer'))).toMatchObject({
      isError: true,
      content: [
        {
          text: `bot_cli_connector_reply_unavailable: Replies to ${source} from a CLI Home aren't available yet. Do not retry.`
        }
      ]
    })
  }
  await fixture.flush()
  expect(await fixture.rows()).toEqual([])
  expect(fixture.posted).toEqual([])
})

it('retains live CLI outbox rows through recovery and accepts durable read proof after restart', async () => {
  const id = await fixture.deliver()
  await read(id)
  await fixture.restartRecovery()
  expect((await fixture.rows())[0]?.fill).toBeUndefined()
  expect(fixture.posted).toEqual([])
  const restarted = await fixture.restart()
  expect((await settled(restarted.reply(id, 'Read before restart'))).isError).not.toBe(true)
  await fixture.flush()
  expect(fixture.posted).toMatchObject([{ outcome: 'answered', prose: 'Read before restart' }])
})

it('closes read unanswered Slack rows on CLI record end through dropped-request recovery', async () => {
  const id = await fixture.deliver()
  await read(id)
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(
    vi.waitFor(async () => {
      const rows = await fixture.journal.read(fixture.sessionId)
      expect(rows).toMatchObject([
        { account: ACCOUNT, deliveryId: 'slack-one', fill: { outcome: 'not_found' } }
      ])
    })
  )
  await fixture.flush()
  expect(fixture.posted).toEqual([
    {
      kind: 'reply',
      conversation: CONNECTOR_KEY,
      deliveryIds: ['slack-one'],
      answerDeliveryId: 'slack-one',
      outcome: 'not_found'
    }
  ])
  expect((await fixture.rows()).some((row) => !row.fill)).toBe(false)
})

it('allows only one concurrent reply to fill an admitted Slack delivery', async () => {
  const id = await fixture.deliver()
  await read(id)
  const results = await settled(
    Promise.all([fixture.reply(id, 'First contender'), fixture.reply(id, 'Second contender')])
  )
  expect(results.filter((result) => result.isError)).toHaveLength(1)
  await fixture.flush()
  expect(fixture.posted).toHaveLength(1)
  expect(['First contender', 'Second contender']).toContain(fixture.posted[0]?.prose)
})

it('settles carried Slack requests with one explicit answer and no open batch rows', async () => {
  const id = await fixture.deliver('batch-head', CONNECTOR_KEY, [
    {
      kind: 'send',
      deliveryId: 'batch-carried',
      conversation: CONNECTOR_KEY,
      expiresAt: 1_800_000_000_000,
      text: 'One more detail'
    }
  ])
  await read(id)
  expect((await fixture.rows()).map((row) => row.deliveryId).sort()).toEqual([
    'batch-carried',
    'batch-head'
  ])
  expect((await settled(fixture.reply(id, 'Answer to the delivered batch'))).isError).not.toBe(true)
  await fixture.flush()
  expect(fixture.posted).toEqual([
    {
      kind: 'reply',
      conversation: CONNECTOR_KEY,
      deliveryIds: ['batch-head', 'batch-carried'],
      answerDeliveryId: 'batch-head',
      outcome: 'answered',
      prose: 'Answer to the delivered batch'
    }
  ])
  expect((await fixture.rows()).every((row) => row.fill?.outcome === 'answered')).toBe(true)
})
