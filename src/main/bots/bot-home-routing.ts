import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { botHomeKey, type BotHomeOf } from '../../shared/bots/bot-home-of'
import { botHomeSession, type BotHomeSession } from '../../shared/bots/bot-home-session'
import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { requireStructuredHost } from './bot-structured-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { assertBotCliSessionOwner } from './bot-cli-session-access'
import { InvalidArgumentError, type RpcContext } from '../runtime/rpc/core'
import { rehomeBotMail } from './bot-home-mail-routing'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { runtimeBotChats } from './bot-chat-session'

const queues = new WeakMap<OrcaRuntimeService, Map<string, Promise<void>>>()
const switches = new WeakMap<OrcaRuntimeService, Map<string, Promise<unknown>>>()
const RETRY = Symbol('Home changed before delivery')

function state<T>(map: WeakMap<OrcaRuntimeService, Map<string, T>>, runtime: OrcaRuntimeService) {
  let value = map.get(runtime)
  if (!value) {
    value = new Map()
    map.set(runtime, value)
  }
  return value
}

export function requireHomeBot(runtime: OrcaRuntimeService, botId: string): Bot {
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

export async function routeBotHome<T>(
  runtime: OrcaRuntimeService,
  botId: string,
  of: BotHomeOf,
  legacy: (current: () => void, admitted: () => void) => Promise<T>,
  deliver: (home: BotHomeSession, current: () => void, admitted: () => void) => Promise<T> | T
): Promise<T> {
  const key = `${botId}:${botHomeKey(of)}`
  for (;;) {
    await state(switches, runtime)
      .get(key)
      ?.catch(() => undefined)
    const result = await runKeyedSerializedOperation<{ delivery: Promise<T> } | typeof RETRY>(
      state(queues, runtime),
      key,
      async () => {
        await requireStructuredHost(runtime)
        // A switch requested during preparation gets the lock before this delivery retries.
        if (state(switches, runtime).has(key)) {
          return RETRY
        }
        const bot = requireHomeBot(runtime, botId)
        let retry = false
        let accepted = false
        const admission = Promise.withResolvers<void>()
        const admitted = () => {
          accepted = true
          admission.resolve()
        }
        const current = () => {
          if (!accepted && state(switches, runtime).has(key)) {
            retry = true
            throw new Error('Home switched before admission')
          }
        }
        const delivery = Promise.resolve().then(() =>
          of === 'owner' && bot.home && !bot.shareViewer
            ? deliver(botHomeSession(bot, of)!, current, admitted)
            : legacy(current, admitted)
        )
        const completed = delivery.then(
          (): { delivery: Promise<T> } | typeof RETRY => (retry ? RETRY : { delivery }),
          (error: unknown): typeof RETRY => {
            if (retry) {
              return RETRY
            }
            throw error
          }
        )
        // Chat holds this queue through admission, never through provider startup or settlement.
        return Promise.race([completed, admission.promise.then(() => ({ delivery }))])
      }
    )
    if (result !== RETRY) {
      return result.delivery
    }
  }
}

export function switchBotHome(context: RpcContext, botId: string, home: BotHomeSession) {
  assertBotCliSessionOwner(context)
  const { runtime } = context
  return changeOwnerHome(runtime, botId, async () => {
    const host = await requireStructuredHost(runtime)
    const bot = requireHomeBot(runtime, botId)
    const record = host.deps.store.getRecord(home.sessionId)
    if (
      bot.firstRun ||
      bot.shareViewer ||
      !record ||
      record.location.workspaceId !== folderWorkspaceKey(bot.folderWorkspaceId) ||
      (record.kind === 'cli' ? 'cli' : 'chat') !== home.kind ||
      (home.kind === 'cli' &&
        (bot.agent !== 'claude' ||
          record.location.executionHostId !== 'local' ||
          record.cli?.botId !== botId ||
          record.provider !== 'claude' ||
          record.cli.endedAt !== null))
    ) {
      throw new InvalidArgumentError('Home must be an existing session of this bot.')
    }
    await runtime.bots.setHomeSession(botId, home)
    return home
  })
}

export function revertEndedBotCliHome(runtime: OrcaRuntimeService, ended: AgentSessionRecord) {
  const botId = ended.cli!.botId
  return changeOwnerHome(runtime, botId, async () => {
    const host = await requireStructuredHost(runtime)
    const record = host.deps.store.getRecord(ended.sessionId)
    const bot = runtime.bots.list().find((entry) => entry.id === botId)
    if (
      !bot ||
      bot.shareViewer ||
      bot.home?.kind !== 'cli' ||
      bot.home.sessionId !== ended.sessionId ||
      !record?.cli ||
      record.cli.endedAt === null
    ) {
      return
    }
    const home: BotHomeSession = {
      kind: 'chat',
      sessionId: await runtimeBotChats(runtime).ensure(botId, 'owner')
    }
    await rehomeBotMail(runtime, botId, home.sessionId)
    await runtime.bots.setHomeSession(botId, home)
    runtime.notifyBotCliHomeEnded(bot.name, record)
  })
}

export function changeOwnerHome<T>(
  runtime: OrcaRuntimeService,
  botId: string,
  work: () => Promise<T>
) {
  const key = `${botId}:owner`
  const pending = runKeyedSerializedOperation(state(queues, runtime), key, work)
  state(switches, runtime).set(key, pending)
  const clear = () => {
    if (state(switches, runtime).get(key) === pending) {
      state(switches, runtime).delete(key)
    }
  }
  void pending.then(clear, clear)
  return pending
}
