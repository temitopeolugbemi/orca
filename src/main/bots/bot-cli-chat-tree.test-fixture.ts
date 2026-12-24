import { expect, vi } from 'vitest'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import { startBotSession } from './bot-chat-session'
import { settled } from './bot-cli-mailbox.test-fixture'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { PTY_ID } from './bot-cli-input.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as host from './bot-structured-host'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { BOT_METHODS } from '../runtime/rpc/methods/bots'
import { BOT_CLI_METHODS } from '../runtime/rpc/methods/bots-cli'
import { BOT_HOME_METHODS } from '../runtime/rpc/methods/bots-home'
import { BotChatTreeReadSchema } from '../../shared/bots/bot-chat-tree-schema'
import { runtimeBotChatTreeIndex } from './bot-chat-tree-host'
import { HOST_TEST_NOW } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'

export const CHAT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
export const TEAM_CHAT = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
export type TreeCaller = Parameters<RpcDispatcher['dispatch']>[1]
export const TREE_OWNER: TreeCaller = {
  caller: { kind: 'desktop' },
  callerScope: { kind: 'owner' }
}

export async function botCliChatTreeFixture() {
  forgetBotCliTurnInput(PTY_ID)
  vi.useFakeTimers()
  vi.setSystemTime(HOST_TEST_NOW)
  const fixture = await botCliSessionFixture({ homeStore: true })
  vi.spyOn(fixture.runtime, 'publishStructuredAgentSessionTab').mockResolvedValue()
  vi.spyOn(fixture.runtime, 'listAutomationsForScope').mockReturnValue({
    automations: [],
    items: []
  })
  vi.spyOn(fixture.runtime, 'listAutomationRunsByAutomation').mockReturnValue(new Map())
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId: 'tree-fixture-seed',
    now: Date.now,
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:tree-fixture',
      workspaceKind: 'folder',
      wslDistro: null
    },
    hostDeps: { store: fixture.store }
  })
  setStructuredAgentSessionHost(rig.host)
  vi.mocked(host.requireStructuredHost).mockResolvedValue(rig.host)
  vi.mocked(host.requireStructuredHostUnlessShuttingDown).mockResolvedValue(rig.host)
  const db = new OrchestrationDb(':memory:')
  vi.spyOn(fixture.runtime, 'getOrchestrationDb').mockReturnValue(db)
  await fixture.runtime.bots.setHome(fixture.bot.id, 'owner', CHAT)
  fixture.bot.shares = [
    {
      kind: 'account',
      shareId: 'member-share',
      accountId: 'member',
      email: 'member@example.invalid',
      addedAt: 1,
      acceptedAt: 2,
      homeSessionId: TEAM_CHAT
    }
  ]
  const createChat = (sessionId: string, userConversationName?: string) =>
    settled(
      startBotSession(fixture.runtime, fixture.bot, {
        sessionId,
        userConversationName,
        actsFor: { actsFor: [{ kind: 'owner' }] }
      })
    )
  await createChat(CHAT)
  await createChat(TEAM_CHAT)
  fixture.runtime.botChatTreeIndex = runtimeBotChatTreeIndex(fixture.runtime)
  const dispatcher = new RpcDispatcher({
    runtime: fixture.runtime,
    methods: [...BOT_METHODS, ...BOT_CLI_METHODS, ...BOT_HOME_METHODS]
  })
  const call = async (
    method: string,
    params: Record<string, unknown>,
    caller: TreeCaller = TREE_OWNER
  ) => {
    const response = await settled(
      dispatcher.dispatch({ id: 'tree', authToken: '', method, params }, caller)
    )
    if (!response.ok) {
      throw new Error(`${response.error.message}: ${JSON.stringify(response.error.data)}`)
    }
    return response.result
  }
  const tree = async (caller: TreeCaller = TREE_OWNER) =>
    BotChatTreeReadSchema.parse(await call('bots.chatTree', { botId: fixture.bot.id }, caller))
  return {
    ...fixture,
    db,
    rig,
    call,
    tree,
    createChat,
    async launch() {
      const result = await call('bots.cli.launch', { botId: fixture.bot.id })
      if (
        !result ||
        typeof result !== 'object' ||
        !('sessionId' in result) ||
        typeof result.sessionId !== 'string'
      ) {
        throw new Error('CLI launch did not return its session')
      }
      const record = fixture.store.requireWritableRecord(result.sessionId)
      expect(record.kind).toBe('cli')
      if (!record.cli) {
        throw new Error('CLI launch did not persist CLI identity')
      }
      return { sessionId: record.sessionId, ...record.cli }
    },
    home: (kind: 'chat' | 'cli', sessionId: string) =>
      call('bots.home.switch', { botId: fixture.bot.id, home: { kind, sessionId } }),
    async close() {
      fixture.runtime.stopBotCliHomeLifecycle()
      fixture.runtime.botChatTreeIndex?.dispose()
      vi.restoreAllMocks()
      await rig.dispose()
      await fixture.close()
      db.close()
      vi.useRealTimers()
    }
  }
}
