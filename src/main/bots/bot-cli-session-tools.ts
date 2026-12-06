import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  getDaemonProvider,
  getProviderRelayHostClient,
  getProviderRelayHostClients
} from '../daemon/providers/lifecycle/daemon-provider-state'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { ptyToolGrantKey, type PtyToolGrantStatus } from '../daemon/protocol/daemon-pty-tool-grant'
import { botToolRelay } from './tool-relay/bot-tool-relay'

export async function requireBotCliToolDaemon(): Promise<DaemonClient> {
  const client = getProviderRelayHostClient()
  await client?.ensureConnectedWithin(5_000)
  if (!client?.getDaemonIdentity()?.ptyToolGrants) {
    throw new Error('Bot CLI sessions require a terminal daemon with tool grant support.')
  }
  return client
}

async function sessionDaemon(record: AgentSessionRecord): Promise<DaemonClient | null> {
  const instance = record.cli?.daemonInstance
  if (!instance) {
    return null
  }
  for (const client of getProviderRelayHostClients()) {
    if (client.getDaemonIdentity()?.launchNonce === instance) {
      return client
    }
    if (!client.getDaemonIdentity()) {
      await client.ensureConnectedWithin(5_000).catch(() => {})
      if (client.getDaemonIdentity()?.launchNonce === instance) {
        return client
      }
    }
  }
  return null
}

const requestFor = (record: AgentSessionRecord) => ({
  ptyId: record.cli!.ptyId,
  sessionId: record.sessionId,
  spawnToken:
    record.cli?.spawnToken ??
    record.lease.ownerProcess?.spawnToken ??
    record.lease.reservedSpawnToken ??
    ''
})

export async function readBotCliDaemonStatus(
  record: AgentSessionRecord
): Promise<PtyToolGrantStatus> {
  const client = await sessionDaemon(record)
  if (client) {
    try {
      const status = await client.request<PtyToolGrantStatus>(
        'ptyToolGrantStatus',
        requestFor(record),
        5_000
      )
      return client.getDaemonIdentity()?.launchNonce === record.cli?.daemonInstance
        ? status
        : { state: 'unknown' }
    } catch {
      return { state: 'unknown' }
    }
  }
  const present = await getDaemonProvider()
    ?.probePtyLiveness(record.cli!.ptyId)
    .catch(() => null)
  return { state: present === false ? 'gone' : 'unknown' }
}

export async function revokeBotCliSessionGrant(record: AgentSessionRecord): Promise<void> {
  const client = await sessionDaemon(record)
  if (!client) {
    return
  }
  const request = requestFor(record)
  if (!request.spawnToken) {
    return
  }
  botToolRelay.kept.keptEnded(client, ptyToolGrantKey(request.ptyId, request.spawnToken))
  await client.request('ptyToolGrantForget', request, 5_000).catch((error: unknown) => {
    console.warn('[bots] The terminal daemon could not confirm tool grant removal:', error)
  })
}
