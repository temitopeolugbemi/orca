import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { revertEndedBotCliHome } from './bot-home-routing'

export function watchBotCliHomeEnds(runtime: OrcaRuntimeService) {
  let stopRecords: (() => void) | undefined
  const follow = () => {
    stopRecords?.()
    const store = getStructuredAgentSessionHost()?.deps?.store
    if (!store?.onRecordsChanged) {
      stopRecords = undefined
      return
    }
    const seen = new Set<string>()
    const changed = (ids: readonly string[]) => {
      for (const id of ids) {
        const record = store?.getRecord(id)
        if (record?.kind === 'cli' && record.cli?.endedAt === null) {
          queueMicrotask(() => runtime.retryBotCliHomeMail(record.cli!.ptyId))
          continue
        }
        if (record?.kind !== 'cli' || !record.cli || record.cli.endedAt === null || seen.has(id)) {
          continue
        }
        seen.add(id)
        void revertEndedBotCliHome(runtime, record).catch((error: unknown) => {
          seen.delete(id)
          console.warn('[bots] Could not restore Chat after the CLI Home ended:', error)
        })
      }
    }
    stopRecords = store.onRecordsChanged(changed)
    // A shutdown can leave the committed end waiting for the Home update.
    changed(store?.listRecords().map((record) => record.sessionId) ?? [])
  }
  const stopHost = onStructuredAgentSessionHostChanged(follow)
  follow()
  return () => {
    stopHost()
    stopRecords?.()
  }
}
