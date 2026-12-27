// @orca-isolated-worker -- Owner and restricted RPC callers share the real session store and tree index.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  botCliChatTreeFixture,
  CHAT,
  TEAM_CHAT,
  TREE_OWNER,
  type TreeCaller
} from './bot-cli-chat-tree.test-fixture'
import { settled } from './bot-cli-mailbox.test-fixture'
import { recordBotCliPtyExit } from './bot-cli-session-status'
import { botChatOffersDelete, botOwnChatTree, orderBotChats } from '../../shared/bots/bot-chat-tree'
import { botChangeConcerns, type BotChangeScope } from '../../shared/bots/bot-change-scope'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { botHomeSession, isOwnerBotHomeSession } from '../../shared/bots/bot-home-session'
import * as treeHost from './bot-chat-tree-host'
import { BotChatTreeReadSchema } from '../../shared/bots/bot-chat-tree-schema'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let fixture: Awaited<ReturnType<typeof botCliChatTreeFixture>>
beforeEach(async () => {
  fixture = await botCliChatTreeFixture()
})
afterEach(async () => {
  await fixture?.close()
})

it('lists live and ended CLI rows only in the owner app tree and pins the selected Home', async () => {
  const ended = await fixture.launch()
  await settled(recordBotCliPtyExit(ended.ptyId, true))
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  const tree = await fixture.tree()
  expect(tree.chats).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        chatId: cli.sessionId,
        kind: 'cli',
        paneKey: cli.paneKey,
        sessionLive: true,
        origin: 'home',
        title: 'Home',
        live: 'idle',
        closed: false
      }),
      expect.objectContaining({
        chatId: ended.sessionId,
        kind: 'cli',
        paneKey: ended.paneKey,
        sessionLive: false,
        origin: 'side',
        closed: true
      }),
      expect.objectContaining({ chatId: CHAT, origin: 'side', title: 'Chat', ownerChat: true }),
      expect.objectContaining({ chatId: TEAM_CHAT, origin: 'side', homeOf: 'Teammate' })
    ])
  )
  expect(tree.chats.filter((row) => row.origin === 'home').map((row) => row.chatId)).toEqual([
    cli.sessionId
  ])
  expect(orderBotChats(tree.chats)[0]?.chatId).toBe(cli.sessionId)
  expect(tree.chats.some((row) => row.kind !== 'cli' && Object.hasOwn(row, 'paneKey'))).toBe(false)
  expect(
    tree.chats
      .filter((row) => row.chatId === CHAT || row.chatId === cli.sessionId)
      .map(botChatOffersDelete)
  ).toEqual([false, false])
  expect(readAgentSessionRecordStore()?.getRecord(cli.sessionId)).toBeNull()
  expect(
    readAgentSessionRecordStore()
      ?.listRecords()
      .some((record) => record.sessionId === cli.sessionId)
  ).toBe(false)
})

it('marks a side-chat Home while keeping room workers and deletion protection on the Chat', async () => {
  const side = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const room = 'bot-group-member-r6-room'
  await fixture.createChat(side)
  await fixture.createChat(room, 'Room work')
  expect((await fixture.tree()).chats.find((row) => row.origin === 'home')?.chatId).toBe(CHAT)
  await fixture.home('chat', side)
  expect((await fixture.tree()).chats.find((row) => row.origin === 'home')?.chatId).toBe(side)
  if (!isOrcaSessionId(room)) {
    throw new Error('Invalid group member session')
  }
  const { dispatch } = fixture.db.createStartingWorkerDispatch({
    taskSpec: 'Room work',
    taskRunId: 'run_legacy_local',
    startOptions: {},
    creator: { kind: 'session', orcaSessionId: room },
    maxDepth: 3
  })
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  expect((await fixture.tree()).chats.find((row) => row.origin === 'home')?.chatId).toBe(
    cli.sessionId
  )
  await fixture.home('chat', side)
  const tree = await fixture.tree()
  expect(tree.chats.filter((row) => row.origin === 'home').map((row) => row.chatId)).toEqual([side])
  expect(orderBotChats(tree.chats)[0]?.chatId).toBe(side)
  expect(tree.chats.find((row) => row.chatId === CHAT)).toMatchObject({
    title: 'Chat',
    ownerChat: true,
    origin: 'side'
  })
  expect(
    tree.chats.filter((row) => row.chatId === CHAT || row.chatId === side).map(botChatOffersDelete)
  ).toEqual([false, false])
  const folded = botOwnChatTree(tree)
  expect(tree.chats.find((row) => row.chatId === room)?.running).toEqual([
    expect.objectContaining({ key: `worker:${dispatch.id}` })
  ])
  expect(folded.chats.some((row) => row.chatId === room)).toBe(false)
  expect(folded.chats.find((row) => row.chatId === CHAT)?.running).toEqual([
    expect.objectContaining({ key: `worker:${dispatch.id}` })
  ])
  expect(folded.chats.find((row) => row.chatId === side)?.running).toEqual([])
})

it('reads owner Home by both kind and id while the Chat pointer stays unchanged', async () => {
  expect(botHomeSession(fixture.bot)).toEqual({ kind: 'chat', sessionId: CHAT })
  expect((await fixture.tree()).chats.find((row) => row.chatId === CHAT)).toMatchObject({
    origin: 'home',
    title: 'Home Chat',
    ownerChat: true
  })
  expect(isOwnerBotHomeSession(fixture.bot, { kind: 'chat', sessionId: CHAT })).toBe(true)
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  expect(fixture.bot.chatSessionId).toBe(CHAT)
  expect(isOwnerBotHomeSession(fixture.bot, { kind: 'cli', sessionId: cli.sessionId })).toBe(true)
  expect(isOwnerBotHomeSession(fixture.bot, { kind: 'cli', sessionId: CHAT })).toBe(false)
  expect(isOwnerBotHomeSession(fixture.bot, { kind: 'chat', sessionId: cli.sessionId })).toBe(false)
  expect(isOwnerBotHomeSession(fixture.bot, { kind: 'chat', sessionId: CHAT })).toBe(false)
  expect(botHomeSession(fixture.bot, { accountId: 'member' })).toEqual({
    kind: 'chat',
    sessionId: TEAM_CHAT
  })
})

async function restrictedUnchanged(caller: TreeCaller) {
  const beforeTree = JSON.stringify(
    await fixture.call('bots.chatTree', { botId: fixture.bot.id }, caller)
  )
  const beforeChats = JSON.stringify(
    await fixture.call('bots.chats', { botId: fixture.bot.id, all: true }, caller)
  )
  const cli = await fixture.launch()
  await fixture.home('cli', cli.sessionId)
  const ready = Promise.withResolvers<void>()
  const readParts = treeHost.readSharedBotChatTreeParts
  let readers = 0
  // Three overlapping callers exercise both the active build and its coalesced rerun.
  const read = vi
    .spyOn(treeHost, 'readSharedBotChatTreeParts')
    .mockImplementation(async (...args) => {
      if (++readers === 3) {
        ready.resolve()
      }
      await ready.promise
      return readParts(...args)
    })
  const [owner, repeatedOwner, restricted] = await Promise.all([
    fixture.tree(TREE_OWNER),
    fixture.tree(TREE_OWNER),
    fixture.call('bots.chatTree', { botId: fixture.bot.id }, caller)
  ])
  read.mockRestore()
  expect(owner.chats.find((row) => row.origin === 'home')?.chatId).toBe(cli.sessionId)
  expect(repeatedOwner.chats.find((row) => row.origin === 'home')?.chatId).toBe(cli.sessionId)
  expect(JSON.stringify(restricted)).toBe(beforeTree)
  expect(
    BotChatTreeReadSchema.parse(restricted).chats.some((row) => Object.hasOwn(row, 'paneKey'))
  ).toBe(false)
  expect(
    JSON.stringify(await fixture.call('bots.chats', { botId: fixture.bot.id, all: true }, caller))
  ).toBe(beforeChats)
}

it('keeps mobile tree and mention bytes unchanged across an owner CLI Home switch', async () => {
  await restrictedUnchanged({
    caller: { kind: 'paired-device', deviceId: 'phone' },
    callerScope: { kind: 'mobile' }
  })
})

it('keeps runtime-paired tree and mention bytes unchanged across an owner CLI Home switch', async () => {
  await restrictedUnchanged({
    caller: { kind: 'paired-device', deviceId: 'desktop' },
    callerScope: { kind: 'runtime-paired', grants: [] }
  })
})

it('keeps teammate tree and mention bytes unchanged across an owner CLI Home switch', async () => {
  await restrictedUnchanged({
    caller: { kind: 'paired-device', deviceId: 'teammate' },
    callerScope: { kind: 'bot-share', botId: fixture.bot.id, accountId: 'member' }
  })
})

async function noticesAfter(action: () => Promise<unknown>) {
  await fixture.tree()
  await settled(vi.advanceTimersByTimeAsync(1_000))
  const notices: BotChangeScope[] = []
  const stop = fixture.runtime.onClientEvent((event) => {
    if (event.type === 'botsChanged') {
      notices.push(event)
    }
  })
  try {
    await action()
    await settled(
      vi.waitFor(() =>
        expect(
          notices.some((notice) =>
            botChangeConcerns(notice, { botId: fixture.bot.id, kinds: ['chats'] })
          )
        ).toBe(true)
      )
    )
  } finally {
    stop()
  }
}

it('publishes a chats change for a CLI launch', async () => {
  await noticesAfter(() => fixture.launch())
  expect(await fixture.call('bots.chats', { botId: fixture.bot.id })).toMatchObject({
    chats: expect.arrayContaining([expect.objectContaining({ kind: 'cli', live: true })])
  })
})

it('publishes a chats change for a non-Home CLI end', async () => {
  const cli = await fixture.launch()
  await noticesAfter(() => recordBotCliPtyExit(cli.ptyId, true))
  expect(await fixture.call('bots.chats', { botId: fixture.bot.id, all: true })).toMatchObject({
    chats: expect.arrayContaining([expect.objectContaining({ id: cli.sessionId, live: false })])
  })
})

it('publishes a chats change for an owner Home switch', async () => {
  const cli = await fixture.launch()
  await noticesAfter(() => fixture.home('cli', cli.sessionId))
  expect(await fixture.call('bots.chats', { botId: fixture.bot.id })).toMatchObject({
    chats: expect.arrayContaining([expect.objectContaining({ id: cli.sessionId, home: true })])
  })
})
