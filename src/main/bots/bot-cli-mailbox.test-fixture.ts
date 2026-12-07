import { randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { vi } from 'vitest'
import type { BotCliToolCaller } from '../../shared/bots/bot-cli-mailbox-tool'
import { botHomeFixture } from './bot-home.test-fixture'
import { botCliMailboxServer } from './bot-cli-mailbox-mcp'
import { ptyToolGrantKey } from '../daemon/protocol/daemon-pty-tool-grant'
import * as daemon from './bot-cli-session-tools'
import { claudeInputScreen } from './bot-cli-input-screen.test-fixture'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

export async function botCliMailboxFixture(options: { initialPrompt?: boolean } = {}) {
  const fixture = await botHomeFixture()
  await fixture.liveLease()
  await fixture.home('cli')
  vi.spyOn(daemon, 'readBotCliDaemonStatus').mockResolvedValue({
    state: 'running',
    pid: process.pid,
    processStartTimeMs: 1,
    incarnationId: 'bot-cli-mailbox-fixture'
  })
  const record = fixture.store.requireWritableRecord(fixture.sessionId)
  let caller: BotCliToolCaller | null = {
    botId: fixture.bot.id,
    sessionId: fixture.sessionId,
    grantKey: ptyToolGrantKey(record.cli!.ptyId, record.lease.ownerProcess!.spawnToken),
    daemonInstance: 'daemon-fixture'
  }
  const identity = caller
  const server = botCliMailboxServer(fixture.runtime, () => caller)
  const client = new Client({ name: 'bot-cli-mailbox-fixture', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  let turn = 0
  const prompt = () => {
    fixture.paint(claudeInputScreen('', false))
    fixture.runtime.observeBotCliHook({
      ...fixture.event('UserPromptSubmit'),
      hostTurn: { owner: 'provider-session', currentTurnKey: `mailbox-turn-${++turn}` },
      hasExplicitPrompt: true,
      payload: { agentType: 'claude', state: 'working', prompt: 'Read Orca mail' }
    })
  }
  if (options.initialPrompt !== false) {
    prompt()
  }
  return {
    ...fixture,
    client,
    identity,
    prompt,
    setCaller: (value: BotCliToolCaller | null) => {
      caller = value
    },
    read: (messageId: string) =>
      client.callTool({ name: 'read_message', arguments: { messageId } }),
    async otherCli() {
      const sessionId = randomUUID()
      const now = Date.now()
      const { record: other } = await fixture.store.founding.commit({
        sessionId,
        location: record.location,
        provider: 'claude',
        accountHome: record.accountHome,
        expectedFence: null,
        spawnToken: '',
        claimKeyId: 'mailbox-fixture',
        handoffOperationId: null,
        probe: { outcome: 'reservation-unused' },
        cli: {
          botId: fixture.bot.id,
          ptyId: 'other-bot-cli-pty',
          paneKey: 'other-bot-cli-tab:other-bot-cli-leaf',
          terminal: 'term_other_bot_cli',
          daemonInstance: 'daemon-fixture',
          startedAt: now,
          endedAt: null
        },
        operation: {
          callerKey: 'mailbox-fixture',
          operationId: mintAgentSessionOperationId(now),
          fingerprint: sessionId
        },
        now
      })
      return other
    },
    async close() {
      await client.close()
      await server.close()
      await fixture.close()
    }
  }
}
