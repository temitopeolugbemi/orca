import type { ToolRelayFrontKept } from './daemon-tool-relay-front-protocol'
import type { DaemonEndpointIdentity } from './daemon-hello-protocol'

export type BotCliPtyMarker = { paneKey?: string }

export type PtyToolGrant = {
  daemonInstance: string
  sessionId: string
  spawnToken: string
  kept: ToolRelayFrontKept
}

export const ptyToolGrantKey = (ptyId: string, spawnToken: string): string =>
  `pty:${ptyId}:${spawnToken}`

export type PtyToolGrantStatus =
  | { state: 'gone' | 'unknown' | 'launching' | 'mismatch' }
  | { state: 'running'; pid: number; processStartTimeMs: number | null; incarnationId: string }

export type PtyToolGrantRequest = {
  id: string
  type: 'ptyToolGrantStatus' | 'ptyToolGrantForget'
  payload: { ptyId: string; sessionId: string; spawnToken: string }
}

export function assertPtyToolGrantDaemon(
  grant: PtyToolGrant | undefined,
  identity: DaemonEndpointIdentity | null,
  attachOnly: boolean
): void {
  if (
    grant &&
    (attachOnly || !identity?.ptyToolGrants || identity.launchNonce !== grant.daemonInstance)
  ) {
    throw new Error('The bot CLI tool grant belongs to another terminal daemon.')
  }
}
