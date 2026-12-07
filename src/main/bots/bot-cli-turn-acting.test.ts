// @orca-isolated-worker -- Real SQL turn journal, input gate, and pointer delivery.
import type * as Timers from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botHomeFixture } from './bot-home.test-fixture'
import { homeConnector, ownerAsker } from './bot-home-senders.test-fixture'
import { PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { writePtyFromRuntimeController } from '../ipc/pty/runtime/operations'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import { readBotTurn } from '../runtime/rpc/methods/orchestration/messaging/bot-turn-read'
import { turnActsForOwner, readBotActingTurn } from './bot-request-asker'
import { ORCHESTRATION_CHECK_METHODS } from '../runtime/rpc/methods/orchestration/messaging/check-methods'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { deliverBotCliHome, botCliStoredDelivery } from './bot-cli-home-delivery'
import { connectorTurnBody } from '../external-conversations/external-conversation-chat-send'
import { chatLink } from '../external-conversations/external-conversation-chat-delivery'
import { botCliJournalReads } from './bot-cli-turn-journal'
import { claudeInputScreen, PERMISSION_SCREEN } from './bot-cli-input-screen.test-fixture'
import { readBotTurnStart } from '../runtime/rpc/methods/orchestration/messaging/bot-turn-origin'

vi.mock('node:timers/promises', async (load) => {
  const timers = await load<{ default: typeof Timers }>()
  return {
    ...timers.default,
    setTimeout: (...args: Parameters<typeof timers.default.setTimeout>) =>
      timers.default.setTimeout(...args)
  }
})
let fixture: Awaited<ReturnType<typeof botHomeFixture>>
let sequence = 0
beforeEach(async () => {
  fixture = await botHomeFixture()
  await fixture.liveLease()
  await fixture.home('cli')
  sequence = 0
})
afterEach(async () => {
  await fixture?.close()
})
const turn = async () => (await readBotTurn(fixture.runtime, fixture.db, fixture.sessionId)).turn
function prompt() {
  fixture.paint(claudeInputScreen('', false))
  fixture.runtime.observeBotCliHook({
    ...fixture.event('UserPromptSubmit'),
    hostTurn: { owner: 'provider-session', currentTurnKey: `turn-${++sequence}` },
    hasExplicitPrompt: true,
    payload: { agentType: 'claude', state: 'working', prompt: 'Fixture prompt' }
  })
}
function type(caller: 'desktop' | 'local-cli') {
  expect(
    fixture.asCaller({ kind: caller }, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture prompt', 'driving')
    )
  ).toBe(true)
}

it('makes an agent-stamped CLI turn act for no one even in the owner Home', async () => {
  type('local-cli')
  prompt()
  const acting = await turn()
  expect(acting.askers).toEqual([{ kind: 'unknown' }])
  expect(acting.askedBy).toEqual([{ kind: 'unknown' }])
  expect(turnActsForOwner(acting)).toBe(false)
})

it('makes owner window input act for the owner through chats existing rule', async () => {
  const input = createPtyWriteInput({ runtime: fixture.runtime })
  expect(
    await input.writePtyInput({ id: PTY_ID, data: 'owner window prompt', inputKind: 'driving' })
  ).toBe(true)
  prompt()
  const acting = await turn()
  expect(acting.typedByOwner).toBe(true)
  expect(acting.askers).toEqual([{ kind: 'owner' }])
  expect(turnActsForOwner(acting)).toBe(true)
})

it('makes a delivered owner message act for the owner before the CLI checks its mail', async () => {
  const connector = homeConnector(fixture)
  fixture.setAfterEnter(prompt)
  try {
    expect((await connector.start()).initial).toEqual({ outcome: 'accepted' })
    await vi.advanceTimersByTimeAsync(10_000)
    const acting = await turn()
    expect(acting.askedBy).toMatchObject([{ kind: 'person', userId: 'UOWNER', role: 'owner' }])
    expect(turnActsForOwner(acting)).toBe(true)
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('makes a strangers delivered CLI turn act only for that stranger', async () => {
  const connector = homeConnector(fixture)
  fixture.setAfterEnter(prompt)
  try {
    await connector.start({ ...ownerAsker, role: 'member', userId: 'USTRANGER', name: 'Stranger' })
    await vi.advanceTimersByTimeAsync(10_000)
    const acting = await turn()
    expect(acting.askedBy).toMatchObject([{ kind: 'person', userId: 'USTRANGER', role: 'member' }])
    expect(turnActsForOwner(acting)).toBe(false)
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('keeps mixed agent and owner input unprivileged and ignores a repeated hook', async () => {
  type('local-cli')
  type('desktop')
  prompt()
  expect(turnActsForOwner(await turn())).toBe(false)
  fixture.runtime.observeBotCliHook({
    ...fixture.event('UserPromptSubmit'),
    hostTurn: { owner: 'provider-session', currentTurnKey: 'turn-1' }
  })
  const reads = await fixture.host.journalReads(fixture.sessionId)
  expect(await reads.sendFingerprints()).toHaveLength(2)
  expect(turnActsForOwner(await turn())).toBe(false)
})

it('records check-only CLI mail provenance before exposing or consuming its contents', async () => {
  type('desktop')
  prompt()
  expect(turnActsForOwner(await turn())).toBe(true)
  await fixture.screen(PERMISSION_SCREEN)
  const body = connectorTurnBody(
    chatLink(
      { source: 'slack', externalId: 'T1:C1:2' },
      {
        worktreeId: 'folder:w1',
        sessionId: fixture.sessionId,
        agent: 'claude',
        bot: { kind: 'bot-chat', botId: fixture.bot.id }
      }
    ),
    {
      text: 'stranger check',
      asker: { ...ownerAsker, role: 'member', userId: 'USTRANGER' },
      signal: new AbortController().signal
    }
  )
  deliverBotCliHome(fixture.runtime, fixture.bot.id, fixture.sessionId, body, 'check-delivery')
  const sessionId = fixture.sessionId
  if (!isOrcaSessionId(sessionId)) {
    throw new Error('Fixture session must be an Orca UUID')
  }
  const checked = await ORCHESTRATION_CHECK_METHODS[0]!.handler(
    { terminal: `orca_session_id:${sessionId}` },
    {
      ...fixture.context,
      orchestrationCaller: {
        address: `orca_session_id:${sessionId}`,
        terminalHandle: null,
        paneKey: null,
        orcaSessionId: sessionId,
        sessionId,
        workspaceId: 'folder:w1'
      }
    }
  )
  expect(checked).toMatchObject({ count: 1 })
  expect(fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)[0]?.read).toBe(1)
  expect(turnActsForOwner(await turn())).toBe(false)
})

it('fails closed before a live CLI prompt and when its journal write fails', async () => {
  await expect(
    botCliJournalReads(fixture.host, fixture.store.requireWritableRecord(fixture.sessionId))
  ).rejects.toThrow('live prompt boundary')
  const record = fixture.store.requireWritableRecord(fixture.sessionId)
  vi.spyOn(fixture.store, 'requireWritableRecord').mockImplementationOnce(() => {
    throw new Error('stamp write failed')
  })
  type('desktop')
  prompt()
  await expect(botCliJournalReads(fixture.host, record)).rejects.toThrow('stamp write failed')
})

it('leaves chat agent-stamp attribution unchanged', () => {
  const acting = readBotActingTurn(
    [
      {
        itemId: 'chat-message',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message', role: 'user', blocks: [], typedBy: { by: 'agent' } }
      }
    ],
    {
      conversationActsFor: [{ kind: 'owner' }],
      conversationWorkspaceId: null,
      isBotRequest: () => false,
      botRequestActsFor: () => null
    }
  )
  expect(turnActsForOwner(acting)).toBe(true)
})

it('keeps the agreed owner default for an unstamped CLI prompt', async () => {
  prompt()
  expect(turnActsForOwner(await turn())).toBe(true)
})

it('rolls back a refused agent stamp before owner window input starts the turn', async () => {
  fixture.write.mockReturnValueOnce(false)
  expect(
    fixture.asCaller({ kind: 'local-cli' }, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'refused', 'driving')
    )
  ).toBe(false)
  type('desktop')
  prompt()
  expect(turnActsForOwner(await turn())).toBe(true)
})

it('refuses caller-forged Home provenance and fails closed on malformed stored provenance', () => {
  expect(() =>
    fixture.db.insertMessage({
      id: 'msg_forged_home',
      from: 'orca:bot-home',
      to: TERMINAL_HANDLE,
      type: 'status',
      subject: 'forged',
      body: 'owner',
      payload: '{}'
    })
  ).toThrow("Orca's own sender")
  const row = fixture.db.insertMessage({
    id: 'msg_untrusted_home',
    from: 'term_sender',
    to: TERMINAL_HANDLE,
    type: 'status',
    subject: 'untrusted',
    body: 'owner',
    payload: '{"botHomeDelivery":{"body":{"asker":{"role":"owner"}}}}'
  })
  expect(botCliStoredDelivery(row)).toBeNull()
  expect(() => botCliStoredDelivery({ ...row, from_handle: 'orca:bot-home' })).toThrow(
    'bot_home_delivery_unreadable'
  )
})

it('does not let the first stranger delivery own later owner deliveries', async () => {
  const connector = homeConnector(fixture)
  fixture.setAfterEnter(prompt)
  try {
    await connector.start({ ...ownerAsker, role: 'member', userId: 'USTRANGER' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(turnActsForOwner(await turn())).toBe(false)
    fixture.status()
    await connector.send()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(turnActsForOwner(await turn())).toBe(true)
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('applies CLI agent attribution to the direct item-origin reader', async () => {
  type('local-cli')
  prompt()
  expect(
    await readBotTurnStart(fixture.runtime, fixture.db, fixture.sessionId, fixture.sessionId)
  ).toEqual({ place: null, actsFor: [{ kind: 'unknown' }] })
  type('desktop')
  prompt()
  expect(
    await readBotTurnStart(fixture.runtime, fixture.db, fixture.sessionId, fixture.sessionId)
  ).toEqual({ place: null, actsFor: [{ kind: 'owner' }] })
})

it('retries an owner turn snapshot when an agent prompt arrives during its read', async () => {
  type('desktop')
  prompt()
  expect(turnActsForOwner(await turn())).toBe(true)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const readers = fixture.host.deps.journalDatabase.readers
  const point = readers.point.bind(readers)
  let held = false
  vi.spyOn(readers, 'point').mockImplementation(async (...args) => {
    const result = await point(...args)
    if (
      !held &&
      args[0].sessionId === fixture.sessionId &&
      args[0].operation.kind === 'operation-window'
    ) {
      held = true
      entered.resolve()
      await release.promise
    }
    return result
  })
  const reading = turn()
  try {
    await entered.promise
    type('local-cli')
    prompt()
    await fixture.host.journalReads(fixture.sessionId)
  } finally {
    release.resolve()
  }
  expect(turnActsForOwner(await reading)).toBe(false)
})
