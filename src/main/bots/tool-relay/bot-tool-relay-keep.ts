import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { ptyToolGrantKey } from '../../daemon/protocol/daemon-pty-tool-grant'
import type { BotCliToolCaller } from '../../../shared/bots/bot-cli-mailbox-tool'
import type { RelayGrant } from './bot-tool-relay-grants'

/** A launch's front: its loopback origin and the daemon start holding it. */
export type ToolRelayFront = { origin: string; daemonInstance: string }

/** A chat's launch whose agent the terminal daemon will run in `cwd`, so it may outlive the app.
 * `spawnToken` names the launch attempt, so overlapping launches of one chat keep their own grants. */
export type ToolRelayKeep = {
  chatKey: string
  cwd: string
  spawnToken?: string
  pty?: { client: DaemonClient; ptyId: string }
}

export type AdoptedRelay = {
  chatKey: string
  pending?: true
  grants: { owner: string; token: string }[]
  caller?: { owner: string; token: string }
}
export type AdoptedRelays = { relays: Map<string, AdoptedRelay>; holders: Map<string, number> }

export function ptyToolCallerOf(
  token: string,
  grant: RelayGrant | undefined,
  adopted: ReadonlyMap<DaemonClient, AdoptedRelays>
): BotCliToolCaller | null {
  if (!grant?.folders.bot) {
    return null
  }
  let caller: BotCliToolCaller | null = null
  for (const [client, held] of adopted) {
    for (const [key, relay] of held.relays) {
      if (
        !key.startsWith('pty:') ||
        !relay.grants.some((entry) => entry.token === token && entry.owner === grant.owner)
      ) {
        continue
      }
      const daemonInstance = client.getDaemonIdentity()?.launchNonce
      if (caller || !daemonInstance) {
        return null
      }
      caller = { botId: grant.owner, sessionId: relay.chatKey, grantKey: key, daemonInstance }
    }
  }
  return caller
}

/** One fewer relay holds the token; true when none does any more. */
export function release(adopted: AdoptedRelays, token: string): boolean {
  const count = (adopted.holders.get(token) ?? 1) - 1
  if (count > 0) {
    adopted.holders.set(token, count)
    return false
  }
  adopted.holders.delete(token)
  return true
}

export function keepsTools(client: DaemonClient, pty: ToolRelayKeep['pty']): boolean {
  const identity = client.getDaemonIdentity()
  return Boolean(
    identity?.toolRelayFront &&
    (pty ? identity.ptyToolGrants : identity.providerRelay && identity.providerRelayKeep)
  )
}

export function retainPtyGrant(
  clients: Map<DaemonClient, AdoptedRelays>,
  keep: ToolRelayKeep,
  owner: string,
  token: string
): void {
  if (!keep.pty) {
    return
  }
  const client = keep.pty.client
  const adopted = clients.get(client) ?? { relays: new Map(), holders: new Map() }
  const key = ptyToolGrantKey(keep.pty.ptyId, keep.spawnToken!)
  adopted.relays.set(key, { chatKey: keep.chatKey, pending: true, grants: [{ owner, token }] })
  adopted.holders.set(token, 1)
  clients.set(client, adopted)
}

export function preservePendingPtyGrants(
  earlier: AdoptedRelays | undefined,
  next: AdoptedRelays
): void {
  for (const [key, relay] of earlier?.relays ?? []) {
    if (relay.pending && !next.relays.has(key)) {
      next.relays.set(key, relay)
      for (const grant of relay.grants) {
        next.holders.set(grant.token, (next.holders.get(grant.token) ?? 0) + 1)
      }
    }
  }
}
