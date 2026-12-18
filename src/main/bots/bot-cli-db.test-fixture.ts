import { basename, join } from 'node:path'
import { vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import type { BotsDbWorkerRequest } from './db-worker/bots-db-worker-protocol'
import { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from './db-worker/bots-db-worker-entry'

const clients = new Set<BotsDbWorkerClient>()
const calls = new WeakMap<BotsDbWorkerClient, BotsDbWorkerClient['call']>()
const call = BotsDbWorkerClient.prototype.call

function connect(db: BotsDbWorkerClient, root: string): BotsDbWorkerClient['call'] {
  const existing = calls.get(db)
  if (existing) {
    return existing
  }
  const client = new BotsDbWorkerClient(
    inProcessWorker((request: BotsDbWorkerRequest) =>
      // Teardown restores path mocks before late runtime callbacks finish.
      handleBotsDbRequest({ ...request, path: join(root, basename(request.path)) })
    ).factory
  )
  const connected = call.bind(client)
  db.call = connected
  calls.set(db, connected)
  clients.add(client)
  return connected
}

export function prepareBotCliDbWorker(root: string): void {
  // Store-backed runtime construction can start items work before returning the runtime.
  vi.spyOn(BotsDbWorkerClient.prototype, 'call').mockImplementation(function (
    this: BotsDbWorkerClient,
    ...args
  ) {
    return connect(this, root)(...args)
  })
}

export function installBotCliDbWorker(runtime: OrcaRuntimeService, root: string): void {
  connect(runtime['botsDb'], root)
}

export function closeBotCliDbWorkers(): void {
  for (const client of clients) {
    client.dispose()
  }
  clients.clear()
  closeBotsDbStores()
}
