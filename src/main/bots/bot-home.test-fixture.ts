import { vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from './bot.test-fixture'
import { botCliInputFixture } from './bot-cli-input.test-fixture'
import { mailboxLayoutStore } from '../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-layout-store.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { RpcContext } from '../runtime/rpc/core'
import { reserveBotCliSessionLease, proveBotCliSessionLease } from './bot-cli-session-lease'
import * as processIdentity from '../runtime/agent-session/ownership/agent-session-process-identity-probe'

export async function botHomeFixture() {
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    location: {
      executionHostId: 'local',
      workspaceId: 'folder:w1',
      workspaceKind: 'folder',
      wslDistro: null
    }
  })
  rig.dispatch.mockImplementation(async ({ clientMessageId }) => ({
    state: 'accepted',
    providerIdentity: { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: clientMessageId }
  }))
  let bot = makeTestBot({ id: 'bot-fixture', agent: 'claude', chatSessionId: HOST_TEST_SESSION })
  const store = mailboxLayoutStore()
  Object.assign(store, {
    getBots: () => [bot],
    saveBot: (value: Bot) => {
      bot = value
    },
    removeBot: () => false,
    getProjectGroups: () => [],
    createProjectGroup: () => {
      throw new Error('No group creation in this fixture')
    },
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: () => {
      throw new Error('No folder write in this fixture')
    },
    flushPendingOrThrowAsync: async () => {},
    getSettings: () => ({ workspaceDir: '', botsEnabled: true })
  })
  const fixture = await botCliInputFixture({
    workspaceId: 'folder:w1',
    runtimeStore: store,
    host: rig.host
  })
  vi.spyOn(fixture.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  fixture.echoPointers()
  const context: RpcContext = {
    runtime: fixture.runtime,
    caller: { kind: 'desktop' },
    callerScope: { kind: 'owner' }
  }
  return {
    ...fixture,
    context,
    profile: store,
    rig,
    chatId: HOST_TEST_SESSION,
    get bot() {
      return bot
    },
    async liveLease() {
      vi.spyOn(processIdentity, 'readProcessStartTimeMs').mockResolvedValue(1)
      const reserved = await reserveBotCliSessionLease(
        fixture.store,
        fixture.store.requireWritableRecord(fixture.sessionId),
        'fixture'
      )
      await proveBotCliSessionLease(fixture.store, reserved, process.pid)
    },
    async home(kind: 'chat' | 'cli') {
      await fixture.runtime.bots.setHomeSession(bot.id, {
        kind,
        sessionId: kind === 'cli' ? fixture.sessionId : HOST_TEST_SESSION
      })
    },
    async close() {
      vi.useRealTimers()
      await rig.dispose()
      await fixture.close()
    }
  }
}
