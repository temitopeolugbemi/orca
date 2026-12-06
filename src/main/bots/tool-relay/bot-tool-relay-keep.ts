import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { ptyToolGrantKey } from '../../daemon/protocol/daemon-pty-tool-grant'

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
