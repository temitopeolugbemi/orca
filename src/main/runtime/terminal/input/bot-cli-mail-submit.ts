import { setTimeout as delay } from 'node:timers/promises'
import type { DeferredPointerComposerState } from './agent-composer-draft-reader'

export async function confirmBotCliMailNotice(deps: {
  signal: AbortSignal
  waitUntilIdle: () => Promise<void>
  prepareScreen: () => Promise<void>
  canWrite: () => boolean
  readNotice: () => DeferredPointerComposerState
  writeEnter: () => boolean
}): Promise<boolean> {
  let retried = false
  while (true) {
    await delay(1000, undefined, { signal: deps.signal })
    await deps.waitUntilIdle()
    await deps.prepareScreen()
    if (!deps.canWrite()) {
      continue
    }
    const notice = deps.readNotice()
    if (notice === 'unreadable') {
      continue
    }
    if (notice === 'missing') {
      return false
    }
    if (retried || !deps.writeEnter()) {
      return true
    }
    retried = true
  }
}
