import type { Bot } from '../../../../shared/bot-types'
import type { BotChatRow } from '../../../../shared/bots/bot-chat-row'
import { agentSessionLeaseAdmitsWriter } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { assertBotCliSessionOwner } from '../../../bots/bot-cli-session-access'
import { botCliSessionRecords } from '../../../bots/bot-cli-session-input'
import { createCanonicalOrcaSessionResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { InvalidArgumentError, type RpcContext } from '../core'
import { botHomeSession } from '../../../../shared/bots/bot-home-session'

export function ownerBotSessionRows(
  context: RpcContext,
  bot: Pick<Bot, 'id' | 'home' | 'chatSessionId' | 'shares' | 'shareViewer'>,
  chats: BotChatRow[],
  callerSessionId: string | null,
  all: boolean
): BotChatRow[] {
  try {
    assertBotCliSessionOwner(context)
  } catch (error) {
    if (error instanceof InvalidArgumentError) {
      return chats
    }
    throw error
  }
  const root = createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())
  const home = botHomeSession(bot)
  const homeId =
    home?.kind === 'chat' && isOrcaSessionId(home.sessionId)
      ? root(home.sessionId)
      : home?.sessionId
  const rows = chats.map((chat): BotChatRow => {
    const { homeOf, ...row } = chat
    const ownerHome = home ? home.kind === 'chat' && chat.id === homeId : homeOf === 'owner'
    const of = ownerHome ? 'owner' : homeOf === 'owner' ? undefined : homeOf
    return { ...row, kind: 'chat', home: of !== undefined, ...(of ? { homeOf: of } : {}) }
  })
  for (const record of botCliSessionRecords()) {
    if (record.cli?.botId !== bot.id) {
      continue
    }
    const live = record.cli.endedAt === null && agentSessionLeaseAdmitsWriter(record.lease)
    // Like a closed chat, an ended session is listed only when every chat is asked for.
    if (!live && !all) {
      continue
    }
    const ownerHome = home?.kind === 'cli' && record.sessionId === homeId
    rows.push({
      id: record.sessionId,
      kind: 'cli',
      live,
      title: record.conversationName ?? null,
      lastActivityAt: record.lastTurn?.at ?? record.updatedAt,
      lastAsked: record.lastTurn?.prompt ?? null,
      lastSaid: record.lastTurn?.reply ?? null,
      home: ownerHome,
      ...(ownerHome ? { homeOf: 'owner' } : {}),
      self: record.sessionId === callerSessionId,
      closed: !live,
      ...(!live ? { reason: 'ended' } : {})
    })
  }
  return rows.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}
