// Starts the agent-question reconciler when the orchestration database opens: it follows each
// installed chat host's status observations and every terminal agent's phase changes.
import type { OrchestrationDb } from '../../db/orchestration-db'
import { QuestionReconciler, type QuestionReconcilerDeps } from './question-reconciler'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { QuestionPartyReads } from './question-party-facts'
import {
  chatTurnRunning,
  type ChatStateReader
} from '../../../../native-chat/agent-session-wire/observations/chat-turn-running'
import { botCliSessionForPane, botCliSessionRecords } from '../../../../bots/bot-cli-session-input'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'

export type QuestionReconcilerInstall = Omit<
  QuestionReconcilerDeps,
  'terminalParty' | 'reads' | 'notices'
> & {
  reads: Omit<QuestionPartyReads, 'chatRunning'>
  /** As the reconciler's, with the chat status reader for the notice's wording. */
  notices(
    taker: string,
    messageIds: readonly string[],
    readChat: ChatStateReader
  ): ReturnType<QuestionReconcilerDeps['notices']>
  terminalOfPty(ptyId: string): string | null
  terminalOfPane(paneKey: string): string | null
  readBotCliStatus(paneKey: string): AgentStatusIpcPayload | null
  subscribePanes(listener: (change: AgentPaneChange) => void): () => void
}

export function installQuestionReconciler(
  db: OrchestrationDb,
  install: QuestionReconcilerInstall
): { reconciler: QuestionReconciler; stop: () => void } {
  const terminalParty = (handle: string | null) => (handle ? `terminal:${handle}` : null)
  let readChat: ChatStateReader | null = null
  const readChatNow: ChatStateReader = async (sessionId) => (await readChat?.(sessionId)) ?? null
  const cliRunning = (sessionId: string): boolean | null => {
    const record = botCliSessionRecords().find((record) => record.sessionId === sessionId)
    if (!record?.cli) {
      return null
    }
    if (record.cli.endedAt !== null) {
      return false
    }
    const row = install.readBotCliStatus(record.cli.paneKey)
    // Permission waits and missing rows cannot prove a CLI turn ended.
    return (
      row?.state !== 'done' ||
      row.turnEndedAt === undefined ||
      row.turnEndedAt < record.cli.startedAt
    )
  }
  const reconciler = new QuestionReconciler(db, {
    ...install,
    notices: (taker, messageIds) => install.notices(taker, messageIds, readChatNow),
    reads: {
      ...install.reads,
      // The chat's journal now, never its last event: a take can commit just before its turn shows.
      chatRunning: async (sessionId) => {
        const cli = cliRunning(sessionId)
        if (cli !== null) {
          return cli
        }
        const state = await readChatNow(sessionId)
        return state ? chatTurnRunning(state) : null
      }
    },
    terminalParty: (ptyId) => terminalParty(install.terminalOfPty(ptyId))
  })
  let stopRecords: (() => void) | undefined
  const followChats = () => {
    readChat = null
    stopRecords?.()
    const host = getStructuredAgentSessionHost()
    stopRecords = host?.deps.store.onRecordsChanged((ids) => {
      for (const id of ids) {
        const running = cliRunning(id)
        if (running !== null) {
          reconciler.terminalChanged(install.sessionParty(id), running)
        }
      }
    })
    return host?.subscribeTurnCompletions({
      id: 'agent-question-reconciler',
      emit: () => undefined,
      readsState: (read) => (readChat = read),
      onObserved: (sessionId, running) => reconciler.chatObserved(sessionId, running),
      onClosed: (sessionId) => reconciler.chatObserved(sessionId, false)
    })
  }
  let stopChats = followChats()
  const stopHost = onStructuredAgentSessionHostChanged(() => {
    stopChats?.()
    stopChats = followChats()
    // A new host reads the chats and sender records an earlier decision couldn't.
    reconciler.decideAll()
  })
  const stopPanes = install.subscribePanes((change) => {
    const phase = change.kind === 'moved' ? change.to : change.phase
    if (reconciler.watching()) {
      const cli = botCliSessionForPane(change.paneKey)
      if (cli) {
        reconciler.terminalChanged(
          install.sessionParty(cli.sessionId),
          cliRunning(cli.sessionId) === true
        )
      }
      const party = terminalParty(install.terminalOfPane(change.paneKey))
      reconciler.terminalChanged(party, phase === 'working')
    }
  })
  // A chat taker is decided once a chat host can read it; until then it would read as stopped.
  const stopEdges = reconciler.start(
    (taker) => !taker.startsWith('session:') || getStructuredAgentSessionHost() !== null
  )
  return {
    reconciler,
    stop: () => {
      stopEdges()
      stopPanes()
      stopHost()
      stopChats?.()
      stopRecords?.()
    }
  }
}
