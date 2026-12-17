// @orca-isolated-worker -- Real journals and mailbox with a recording bot CLI PTY.
import type * as Timers from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botHomeFixture } from './bot-home.test-fixture'
import { homeAsk, homeAutomation, homeConnector, homeMail } from './bot-home-senders.test-fixture'
import { PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { claudeInputScreen, PERMISSION_SCREEN } from './bot-cli-input-screen.test-fixture'
import { isMailboxPointer } from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { switchBotHome } from './bot-home-routing'
import { botCliStoredDelivery } from './bot-cli-home-delivery'
import { runtimeBotChats } from './bot-chat-session'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { settled } from './bot-cli-mailbox.test-fixture'

vi.mock('node:timers/promises', async (load) => {
  const timers = await load<{ default: typeof Timers }>()
  return {
    ...timers.default,
    setTimeout: (...args: Parameters<typeof timers.default.setTimeout>) =>
      timers.default.setTimeout(...args)
  }
})
let fixture: Awaited<ReturnType<typeof botHomeFixture>>
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botHomeFixture()
})
afterEach(async () => {
  await fixture?.close()
})
const mail = () => fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)
const pointerWrites = () => fixture.write.mock.calls.filter(([, data]) => isMailboxPointer(data))

async function pointerDelivered() {
  await vi.advanceTimersByTimeAsync(10_000)
  expect(pointerWrites()).toHaveLength(1)
  expect(fixture.write.mock.calls.filter(([, data]) => data === '\r')).toEqual([[PTY_ID, '\r']])
  expect(mail().every((row) => !!row.delivered_at)).toBe(true)
}

it('routes connector deliveries and follow-ups through the CLI Home pointer', async () => {
  await fixture.home('cli')
  await fixture.screen(PERMISSION_SCREEN)
  const connector = homeConnector(fixture)
  try {
    expect((await connector.start()).initial).toEqual({ outcome: 'accepted' })
    expect(await connector.send()).toEqual({ outcome: 'accepted' })
    expect(mail()).toHaveLength(2)
    expect(mail().map((row) => botCliStoredDelivery(row)?.asker?.role)).toEqual(['owner', 'owner'])
    fixture.status()
    await fixture.screen(claudeInputScreen('', false))
    await pointerDelivered()
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('routes an automation run through the CLI Home pointer with its original stamp', async () => {
  await fixture.home('cli')
  expect(await homeAutomation(fixture)).toMatchObject({
    sessionId: fixture.sessionId,
    clientMessageId: '1800000000000-000000000000000000000000000000a0'
  })
  expect(mail()).toHaveLength(1)
  expect(botCliStoredDelivery(mail()[0]!)?.automationRun?.runId).toBe('run-home')
  await pointerDelivered()
})

it('routes a bot ask through the CLI Home pointer with its admitted request record', async () => {
  await fixture.home('cli')
  expect(await homeAsk(fixture)).not.toBeNull()
  expect(mail()).toMatchObject([
    { id: 'msg_home_ask', subject: 'ask delivery', to_handle: TERMINAL_HANDLE }
  ])
  expect(fixture.db.getBotRequest('msg_home_ask')).toBeDefined()
  await pointerDelivered()
})

it('routes owner item mail through the CLI Home pointer with the usual holds', async () => {
  await fixture.home('cli')
  await fixture.screen(PERMISSION_SCREEN)
  expect(await homeMail(fixture)).toBe(true)
  await vi.advanceTimersByTimeAsync(12_000)
  expect(mail()).toHaveLength(1)
  expect(mail()[0]).toMatchObject({ from_handle: 'orca:items', delivered_at: null })
  expect(pointerWrites()).toHaveLength(0)
  fixture.status()
  await fixture.screen(claudeInputScreen('', false))
  await pointerDelivered()
})

it('routes connector automation ask and mail deliveries to a selected chat Home as before', async () => {
  await fixture.home('chat')
  const connector = homeConnector(fixture)
  try {
    expect((await connector.start()).initial).toEqual({ outcome: 'accepted' })
    expect(await homeAutomation(fixture)).toMatchObject({ sessionId: fixture.chatId })
    expect(await homeAsk(fixture)).not.toBeNull()
    expect(await homeMail(fixture)).toBe(true)
    expect(mail()).toEqual([])
    const rows = fixture.db.getAllMessagesForHandle(`orca_session_id:${fixture.chatId}`)
    expect(rows.map((row) => row.from_handle).sort()).toEqual(['orca:items', 'term_requester'])
    const journal = (await fixture.host.conversation(fixture.chatId)).journal
    const window = await journal.reads.operationWindow({ latestTurns: 8 })
    const bodies = [
      ...window.snapshot.items.flatMap((row) => (row.body.kind === 'message' ? [row.body] : [])),
      ...(await journal.queuedMessages.list()).map((row) => row.body)
    ]
    expect(bodies.some((body) => body.asker?.userId === 'UOWNER')).toBe(true)
    expect(bodies.some((body) => body.automationRun?.runId === 'run-home')).toBe(true)
    expect(pointerWrites()).toEqual([])
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('queues an in-flight Home delivery and admits it exactly once to the newly selected Home', async () => {
  await fixture.home('chat')
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.mocked(fixture.runtime.ensureStructuredAgentSessionHost).mockImplementationOnce(async () => {
    entered.resolve()
    await release.promise
  })
  const sending = homeAutomation(fixture)
  await entered.promise
  const switching = switchBotHome(fixture.context, fixture.bot.id, {
    kind: 'cli',
    sessionId: fixture.sessionId
  })
  release.resolve()
  await switching
  expect(await sending).toMatchObject({ sessionId: fixture.sessionId })
  expect(mail()).toHaveLength(1)
  const journal = (await fixture.host.conversation(fixture.chatId)).journal
  expect(await journal.reads.sendFingerprints()).toEqual([])
  await pointerDelivered()
})

it('moves held CLI Home mail to a new Home without reinserting its message', async () => {
  await fixture.home('cli')
  await fixture.screen(PERMISSION_SCREEN)
  await homeAutomation(fixture)
  const id = mail()[0]!.id
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(runtimeBotChats(fixture.runtime).ensureHome(fixture.bot.id, 'owner'))
  expect(mail()).toEqual([])
  expect(fixture.db.getMessageById(id)?.to_handle).toBe(`orca_session_id:${fixture.chatId}`)
  expect(
    fixture.db.getAllMessagesForHandle(`orca_session_id:${fixture.chatId}`).map((row) => row.id)
  ).toEqual([id])
  expect(pointerWrites()).toEqual([])
})

it('rechecks Home at chat admission after asynchronous preparation', async () => {
  await fixture.home('chat')
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const send = fixture.host.send.bind(fixture.host)
  vi.spyOn(fixture.host, 'send').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await release.promise
    return send(...args)
  })
  const sending = homeAutomation(fixture)
  await entered.promise
  const switching = switchBotHome(fixture.context, fixture.bot.id, {
    kind: 'cli',
    sessionId: fixture.sessionId
  })
  release.resolve()
  await switching
  expect(await sending).toMatchObject({ sessionId: fixture.sessionId })
  expect(mail()).toHaveLength(1)
  expect(
    await (await fixture.host.conversation(fixture.chatId)).journal.reads.sendFingerprints()
  ).toEqual([])
  await pointerDelivered()
})

it('moves unread pointer mail once and leaves consumed mail at its reader', async () => {
  await fixture.home('cli')
  await homeAutomation(fixture)
  await pointerDelivered()
  const id = mail()[0]!.id
  expect(mail()[0]?.read).toBe(0)
  const read = fixture.message()
  fixture.db.markAsRead([read.id], { kind: 'session', sessionId: fixture.sessionId })
  await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
  await settled(runtimeBotChats(fixture.runtime).ensureHome(fixture.bot.id, 'owner'))
  expect(mail().map((row) => row.id)).toEqual([read.id])
  expect(fixture.db.getMessageById(id)?.to_handle).toBe(`orca_session_id:${fixture.chatId}`)
  expect(
    fixture.db.getAllMessagesForHandle(`orca_session_id:${fixture.chatId}`).map((row) => row.id)
  ).toEqual([id])
})

it('rechecks Home before a card answer is admitted to a chat', async () => {
  await fixture.home('chat')
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const send = fixture.host.send.bind(fixture.host)
  vi.spyOn(fixture.host, 'send').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await release.promise
    return send(...args)
  })
  const sending = runtimeBotChats(fixture.runtime).sendCardAnswer(
    fixture.bot.id,
    undefined,
    'Owner card answer',
    () => {}
  )
  await entered.promise
  const switching = switchBotHome(fixture.context, fixture.bot.id, {
    kind: 'cli',
    sessionId: fixture.sessionId
  })
  release.resolve()
  await switching
  expect(await sending).toMatchObject({ sessionId: fixture.sessionId })
  expect(mail()).toHaveLength(1)
  expect(botCliStoredDelivery(mail()[0]!)?.origin).toBe('card-answer')
  expect(
    await (await fixture.host.conversation(fixture.chatId)).journal.reads.sendFingerprints()
  ).toEqual([])
  await pointerDelivered()
})

it('retries a connector delivery at the new Home before chat admission', async () => {
  await fixture.home('chat')
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const send = fixture.host.send.bind(fixture.host)
  vi.spyOn(fixture.host, 'send').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await release.promise
    return send(...args)
  })
  const connector = homeConnector(fixture)
  try {
    const sending = connector.start()
    await entered.promise
    const switching = switchBotHome(fixture.context, fixture.bot.id, {
      kind: 'cli',
      sessionId: fixture.sessionId
    })
    release.resolve()
    await switching
    expect((await sending).initial).toEqual({ outcome: 'accepted' })
    expect(mail()).toHaveLength(1)
    expect(
      await (await fixture.host.conversation(fixture.chatId)).journal.reads.sendFingerprints()
    ).toEqual([])
    await pointerDelivered()
  } finally {
    release.resolve()
    connector.seam.dispose('connectors_disabled')
  }
})

it('releases the Home queue after connector admission before provider settlement', async () => {
  await fixture.home('chat')
  const settling = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const dispatch = fixture.rig.dispatch.getMockImplementation()!
  fixture.rig.dispatch.mockImplementation(async (...args) => {
    await release.promise
    return dispatch(...args)
  })
  vi.spyOn(fixture.host, 'waitForSendSettlement').mockImplementationOnce(async () => {
    settling.resolve()
    await release.promise
    return undefined
  })
  const connector = homeConnector(fixture)
  const sending = connector.start()
  let switching: Promise<unknown> | undefined
  try {
    await settling.promise
    switching = switchBotHome(fixture.context, fixture.bot.id, {
      kind: 'cli',
      sessionId: fixture.sessionId
    })
    await vi.waitFor(() =>
      expect(fixture.bot.home).toEqual({ kind: 'cli', sessionId: fixture.sessionId })
    )
    await switching
    expect(mail()).toEqual([])
  } finally {
    release.resolve()
    await sending
    await switching
    connector.seam.dispose('connectors_disabled')
  }
})
