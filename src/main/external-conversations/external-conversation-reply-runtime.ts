import { setConnectorClaimSource } from '../native-chat/agent-session-wire/recovery/structured-agent-session-connector-claims'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  findLinkForSession,
  findLinksForSession,
  type ExternalConversationLinkStore
} from './external-conversation-links'
import {
  conversationReplyFill,
  journalAskedByOwner,
  type ConversationReplyFill
} from './external-conversation-reply-fill'
import { usageLimitReplyPause } from './external-conversation-reply-pause'
import { liveEmptyTurnRetry } from './external-conversation-reply-empty-retry'
import { ConnectorReplyRecovery } from './external-conversation-reply-recovery'
import type { Bot } from '../../shared/bot-types'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { botCliRepliesStaying } from '../bots/bot-cli-connector-handover'

/** The reply outbox's fill, boot recovery and watch (design item 125), for one enabled seam. */
export function connectorReplyOutbox(
  store: ExternalConversationLinkStore & { getBots?: () => readonly Bot[] },
  runtime: {
    getOrchestrationDb: () => OrchestrationDb
    getConnectorCloud?: () => { repliesFilled(): void } | null
    structuredAgentSessionLaunchContinuation?: { continued: Promise<unknown> }
  },
  signal: AbortSignal
): { fill: ConversationReplyFill; admitted: (sessionId: string) => void } {
  const journal = () => getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null
  const filled = () => runtime.getConnectorCloud?.()?.repliesFilled()
  const usageLimitDisposition = async (sessionId: string, turnItemId: string) =>
    getStructuredAgentSessionHost()?.usageLimitContinue.disposition(sessionId, turnItemId)
  const { retry, settleWith } = liveEmptyTurnRetry(journal, getStructuredAgentSessionHost, signal)
  const fill = conversationReplyFill(
    journal,
    filled,
    usageLimitReplyPause(journal, usageLimitDisposition, async (sessionId) => {
      const shown = await getStructuredAgentSessionHost()?.readUsageLimitContinue(sessionId)
      return shown?.state === 'scheduled' ? (shown.continueAt ?? shown.resetsAt) : undefined
    }),
    journalAskedByOwner(async (sessionId) =>
      getStructuredAgentSessionHost()?.journalReads(sessionId)
    ),
    retry
  )
  const recovery = new ConnectorReplyRecovery({
    journal,
    chat: getStructuredAgentSessionHost,
    hasSession: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getConversation(sessionId) != null,
    cliSession: (sessionId) => {
      const record = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
      return record?.kind === 'cli' ? record.cli : undefined
    },
    cliRepliesStaying: (sessionId, rows) => {
      const record = getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)
      return record?.cli
        ? botCliRepliesStaying(
            runtime.getOrchestrationDb(),
            record,
            store.getBots?.().find((bot) => bot.id === record.cli!.botId)?.home ?? undefined,
            rows
          )
        : []
    },
    isBot: (sessionId) =>
      findLinksForSession(store, sessionId).some(({ link }) => Boolean(link.bot)),
    agentOf: (sessionId) => findLinkForSession(store, sessionId)?.link.agent ?? '',
    fillTurn: fill,
    filled,
    usageLimitDisposition,
    retrySending: retry.sending,
    // This start's own continuations of restart cuts claim first; whatever they left closes then.
    ...(runtime.structuredAgentSessionLaunchContinuation
      ? { continuationsSettled: runtime.structuredAgentSessionLaunchContinuation.continued }
      : {})
  })
  settleWith(recovery)
  setConnectorClaimSource((sessionId, cut) => recovery.claimFor(sessionId, cut))
  let unwatchStatus: (() => void) | undefined
  let unwatchPauses: (() => void) | undefined
  let unwatchRecords: (() => void) | undefined
  const boot = () => {
    recovery.dispose()
    unwatchStatus?.()
    unwatchPauses?.()
    unwatchRecords?.()
    const host = getStructuredAgentSessionHost()
    unwatchRecords = host?.deps.store.onRecordsChanged((ids) => {
      for (const id of ids) {
        if (host.deps.store.getRecord(id)?.kind === 'cli') {
          recovery.admitted(id)
        }
      }
    })
    // A setting change or a never-loaded chat's close publishes no status: its scheduler says so.
    unwatchPauses = host?.usageLimitContinue.onDispositionChange((id) => recovery.statusChanged(id))
    // Every end of a usage-limit pause publishes the chat's status (its continue's state).
    unwatchStatus = host?.subscribeStatus({
      id: 'connector-reply-pauses',
      emit: (event) => {
        if (event.type === 'status') {
          recovery.statusChanged(event.session.sessionId)
        } else if (event.type === 'snapshot') {
          event.sessions.forEach((session) => recovery.statusChanged(session.sessionId))
        }
      }
    })
    if (host) {
      void recovery.boot()
    }
  }
  const stop = onStructuredAgentSessionHostChanged(boot)
  signal.addEventListener('abort', () => {
    stop()
    unwatchStatus?.()
    unwatchPauses?.()
    setConnectorClaimSource(null)
    unwatchRecords?.()
    recovery.dispose()
  })
  boot()
  return {
    fill: async (turn) => {
      const filledTurn = await fill(turn)
      recovery.turnEnded(turn.sessionId)
      return filledTurn
    },
    admitted: (sessionId) => recovery.admitted(sessionId)
  }
}
