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
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { PTY_ID } from './bot-cli-input.test-fixture'
import { createRuntime } from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { installBotCliDbWorker, prepareBotCliDbWorker } from './bot-cli-db.test-fixture'

const realSetTimeout = globalThis.setTimeout

// The journal worker opens in real time; keep its fake-timer deadline within five times real time.
export async function settled<T>(work: Promise<T>): Promise<T> {
  let done = false
  const tracked = work.finally(() => {
    done = true
  })
  tracked.catch(() => undefined)
  for (let step = 0; step < 1_200 && !done; step++) {
    await vi.advanceTimersByTimeAsync(50)
    await new Promise((resolve) => realSetTimeout(resolve, 10))
  }
  return tracked
}

export async function botCliMailboxFixture(options: { initialPrompt?: boolean } = {}) {
  forgetBotCliTurnInput(PTY_ID)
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
  const restarts: {
    runtime: typeof fixture.runtime
    client: Client
    server: ReturnType<typeof botCliMailboxServer>
  }[] = []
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
    get bot() {
      return fixture.bot
    },
    client,
    identity,
    prompt,
    setCaller: (value: BotCliToolCaller | null) => {
      caller = value
    },
    read: (messageId: string) =>
      client.callTool({ name: 'read_message', arguments: { messageId } }),
    reply: (messageId: string, body: string) =>
      client.callTool({ name: 'reply_message', arguments: { messageId, body } }),
    async restart() {
      fixture.runtime.stopBotCliHomeLifecycle()
      fixture.runtime.botCliAlerts.dispose()
      prepareBotCliDbWorker(fixture.root)
      const { runtime, write } = await createRuntime(fixture.db, {
        restartOf: fixture.runtime,
        foregroundProcess: 'claude',
        size: { cols: 240, rows: 40 },
        getAgentStatusSnapshot: () => fixture.rows,
        getAgentStatusSnapshotForPane: (key) => fixture.rows.filter((row) => row.paneKey === key)
      })
      installBotCliDbWorker(runtime, fixture.root)
      vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
      const server = botCliMailboxServer(runtime, () => caller)
      const client = new Client({ name: 'restarted-bot-cli-mailbox-fixture', version: '1' })
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      restarts.push({ runtime, client, server })
      return {
        runtime,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createRuntime supplies the callable boolean PTY mock.
        write: write as typeof fixture.write,
        client,
        read: (messageId: string) =>
          client.callTool({ name: 'read_message', arguments: { messageId } }),
        reply: (messageId: string, body: string) =>
          client.callTool({ name: 'reply_message', arguments: { messageId, body } })
      }
    },
    async otherCli(terminal = 'term_other_bot_cli') {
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
          terminal,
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
      for (const restarted of restarts) {
        restarted.runtime.stopBotCliHomeLifecycle()
        restarted.runtime.botCliAlerts.dispose()
        await restarted.client.close()
        await restarted.server.close()
      }
      fixture.runtime.stopBotCliHomeLifecycle()
      await client.close()
      await server.close()
      await settled(fixture.runtime.onPtyExit(PTY_ID, 0))
      await fixture.close()
    }
  }
}
