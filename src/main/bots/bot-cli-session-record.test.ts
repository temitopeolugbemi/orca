// @orca-isolated-worker -- This suite owns a temporary session database.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { launchBotCliSession } from './bot-cli-session'
import { readBotCliSessionStatus } from './bot-cli-session-status'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { readPersistedTestAgentSessionStore } from '../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { isPersistedAgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  isPersistedAgentSessionRecord as oldReader,
  isPersistedAgentSessionObservationRecord as oldObservationReader
} from '../../shared/agent-session/lifecycle/agent-session-record-v2.test-fixture'
import { foundAgentSessionRecord } from '../runtime/agent-session/records/agent-session-record-founding'
import { structuredAgentSessionSendBlock } from '../native-chat/agent-session-wire/operations/structured-agent-session-send-preparation'
import { agentDrivesSession } from '../native-chat/agent-session-wire/providers/structured-agent-session-provider-support'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/structured/claude-structured-agent-definition'
import { access } from 'node:fs/promises'
import { join } from 'node:path'

let fixture: Awaited<ReturnType<typeof botCliSessionFixture>>
beforeEach(async () => {
  fixture = await botCliSessionFixture()
})
afterEach(async () => {
  await fixture?.close()
})

it('persists CLI identity in the session store across a store reopen', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1796591000000)
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  await closeTestAgentSessionDatabase(fixture.root)
  const reopened = await openTestAgentSessionRecordStore(fixture.root)
  expect(reopened.getRecord(launched.sessionId)).toMatchObject({
    schemaVersion: 3,
    kind: 'cli',
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: fixture.accountHome },
    launchDirectory: fixture.folder,
    cli: {
      botId: fixture.bot.id,
      ptyId: launched.ptyId,
      terminal: launched.terminal,
      paneKey: launched.paneKey,
      startedAt: 1796591000000,
      endedAt: null
    }
  })
  expect(reopened.listConversations()).toEqual([])
  expect(reopened.getConversation(launched.sessionId)).toBeNull()
  const persisted = await readPersistedTestAgentSessionStore(fixture.root)
  expect(persisted.sessionTabs ?? []).toEqual([])
})

it('keeps CLI rows unreadable to the previous build while chat rows stay readable', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const persisted = await readPersistedTestAgentSessionStore(fixture.root)
  const cli = persisted.records[launched.sessionId]!
  expect(isPersistedAgentSessionRecord(cli)).toBe(true)
  expect(oldReader(cli)).toBe(false)
  expect(oldObservationReader(cli)).toBe(false)
  const chat = foundAgentSessionRecord(
    {
      sessionId: 'chat-existing',
      location: cli.location,
      provider: 'claude',
      accountHome: cli.accountHome
    },
    { claimKeyId: 'chat-key', now: 1796591000000 }
  )
  expect(chat.schemaVersion).toBe(2)
  expect(isPersistedAgentSessionRecord(chat)).toBe(true)
  expect(oldReader(chat)).toBe(true)
})

it('refuses stored CLI rows with missing identity or reversed end times', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const persisted = await readPersistedTestAgentSessionStore(fixture.root)
  const record = persisted.records[launched.sessionId]!
  expect(isPersistedAgentSessionRecord({ ...record, cli: undefined })).toBe(false)
  expect(
    isPersistedAgentSessionRecord({
      ...record,
      cli: { ...record.cli, endedAt: record.cli!.startedAt - 1 }
    })
  ).toBe(false)
  expect(isPersistedAgentSessionRecord({ ...record, schemaVersion: 2 })).toBe(false)
})

it('keeps CLI records out of structured chat execution', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const record = fixture.store.getRecord(launched.sessionId)!
  expect(structuredAgentSessionSendBlock(record)).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_invalid' }
  })
  expect(agentDrivesSession({ definition: () => CLAUDE_STRUCTURED_AGENT }, record)).toBe(false)
})

it('reports the live PTY and persists its first confirmed end time', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1796591000000)
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  await expect(readBotCliSessionStatus(fixture.context, launched.sessionId)).resolves.toEqual({
    sessionId: launched.sessionId,
    kind: 'cli',
    botId: fixture.bot.id,
    terminal: launched.terminal,
    ptyId: launched.ptyId,
    paneKey: launched.paneKey,
    startedAt: 1796591000000,
    endedAt: null,
    live: true,
    lease: 'live',
    alerts: []
  })
  clock.mockReturnValue(1796591001000)
  await fixture.runtime.onPtyExit(launched.ptyId, 0, undefined, { hostExitConfirmed: true })
  await expect(readBotCliSessionStatus(fixture.context, launched.sessionId)).resolves.toMatchObject(
    { live: false, startedAt: 1796591000000, endedAt: 1796591001000, lease: 'released' }
  )
  expect(fixture.store.getRecord(launched.sessionId)!.lease.claimStatus).toBe('released')
  await expect(
    access(join(fixture.root, 'bot-cli-prompts', `${launched.sessionId}.md`))
  ).rejects.toThrow()
  clock.mockReturnValue(1796591002000)
  await fixture.runtime.onPtyExit(launched.ptyId, 0, undefined, { hostExitConfirmed: true })
  await closeTestAgentSessionDatabase(fixture.root)
  const reopened = await openTestAgentSessionRecordStore(fixture.root)
  expect(reopened.getRecord(launched.sessionId)?.cli?.endedAt).toBe(1796591001000)
})

it('does not record an end time from an unconfirmed PTY exit', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  await fixture.runtime.onPtyExit(launched.ptyId, -1, undefined, { hostLost: true })
  expect(fixture.store.getRecord(launched.sessionId)?.cli?.endedAt).toBeNull()
  expect(fixture.store.getRecord(launched.sessionId)?.lease.claimStatus).toBe('live')
})
