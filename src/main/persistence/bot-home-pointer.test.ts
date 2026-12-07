import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from './persistence-test-harness'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { BotSchema } from '../../shared/bots/bot-record-schemas'
import { botHomeSession } from '../../shared/bots/bot-home-session'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-home-'))
  writeDataFile({
    schemaVersion: 1,
    repos: [],
    worktreeMeta: {},
    settings: {},
    ui: {},
    githubCache: { pr: {}, issue: {} },
    workspaceSession: {},
    botsPermissionDefaultMigrated: true,
    bots: [makeTestBot({ agent: 'claude', chatSessionId: 'old-chat' })]
  })
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('persists both Home kinds without replacing the older readers chat pointer', async () => {
  // The previous schema differs only by the new optional field.
  const previous = BotSchema.omit({ home: true })
  for (const home of [
    { kind: 'cli', sessionId: 'cli-home' },
    { kind: 'chat', sessionId: 'new-chat' }
  ] as const) {
    const store = createStore()
    store.saveBot({ ...store.getBots()[0]!, home })
    await store.flushAsync()
    await closeTestStores()
    const saved = readPersistedState().bots![0]!
    expect(saved).toMatchObject({ home, chatSessionId: 'old-chat' })
    const older = previous.parse(saved)
    expect(older).not.toHaveProperty('home')
    expect(older.chatSessionId).toBe('old-chat')
    expect(botHomeSession(createStore().getBots()[0]!)).toEqual(home)
    await closeTestStores()
  }
})

it('keeps a bot readable when a newer build writes an unknown Home kind', () => {
  const bot = BotSchema.parse({
    ...makeTestBot({ chatSessionId: 'old-chat' }),
    home: { kind: 'future', sessionId: 'future-home' }
  })
  expect(bot.home).toBeUndefined()
  expect(botHomeSession(bot)).toEqual({ kind: 'chat', sessionId: 'old-chat' })
})

it('keeps a bot without CLI sessions on its existing chat Home', () => {
  expect(botHomeSession(createStore().getBots()[0]!)).toEqual({
    kind: 'chat',
    sessionId: 'old-chat'
  })
})
