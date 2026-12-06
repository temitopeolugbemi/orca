import { vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type { PtyToolGrant } from '../daemon/protocol/daemon-pty-tool-grant'
import { DaemonToolRelayFront } from '../daemon/tool-relay-front/daemon-tool-relay-front'
import { DaemonPtyToolGrants } from '../daemon/tool-relay-front/daemon-pty-tool-grants'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import * as daemonState from '../daemon/providers/lifecycle/daemon-provider-state'
import { botToolRelay } from './tool-relay/bot-tool-relay'
import { KeptRelayGrants } from './tool-relay/bot-tool-relay-kept-grants'
import { configureKeptToolGrants } from './tool-relay/kept-tool-grants'

export function botCliSessionDaemonFixture(bot: Bot) {
  const front = new DaemonToolRelayFront('fixture-daemon')
  const keeper = new DaemonPtyToolGrants(front)
  const exits = new Map<string, () => void>()
  const client = {
    getDaemonIdentity: () => ({
      launchNonce: 'fixture-daemon',
      ptyToolGrants: true,
      toolRelayFront: true
    }),
    ensureConnectedWithin: async () => {},
    request: async (
      type: 'ptyToolGrantStatus' | 'ptyToolGrantForget',
      payload: { ptyId: string; sessionId: string; spawnToken: string }
    ) => keeper.answer({ id: 'fixture', type, payload }, { authenticatedPairEstablished: true })
  } as unknown as DaemonClient
  vi.spyOn(daemonState, 'getProviderRelayHostClient').mockReturnValue(client)
  vi.spyOn(daemonState, 'getProviderRelayHostClients').mockReturnValue([client])
  const makeGrants = () => {
    const kept = new KeptRelayGrants(async () => null)
    vi.spyOn(kept.fronts, 'current').mockResolvedValue({
      origin: 'http://127.0.0.1:4100',
      daemonInstance: 'fixture-daemon'
    })
    return kept
  }
  let grants = makeGrants()
  configureKeptToolGrants({ bots: () => [bot] })
  vi.spyOn(botToolRelay, 'grant').mockImplementation((owner, folders, options) =>
    grants.grant(
      owner,
      folders,
      async () => 'http://127.0.0.1:4101',
      options?.keepFor,
      options?.hostRevocationGeneration
    )
  )
  vi.spyOn(botToolRelay.kept, 'keptEnded').mockImplementation((daemon, key) =>
    grants.keptEnded(daemon, key)
  )
  vi.spyOn(botToolRelay, 'botOf').mockImplementation((token) => grants.of(token)?.owner ?? null)
  return {
    keeper,
    front,
    client,
    get grants() {
      return grants
    },
    async spawn(ptyId: string, grant: PtyToolGrant, env: Record<string, string> | undefined) {
      const held = keeper.begin(ptyId, grant, env)
      const exit = Promise.withResolvers<void>()
      exits.set(ptyId, exit.resolve)
      keeper.disposition(ptyId, held, {
        kind: 'physical',
        completion: exit.promise,
        exitCode: () => null
      })
      await keeper.started(ptyId, held, {
        isNew: true,
        pid: 43121,
        incarnationId: 'fixture-incarnation'
      })
    },
    async exitPty(ptyId: string) {
      const keys = front.kept.list().map((entry) => entry.relayId)
      exits.get(ptyId)?.()
      await Promise.resolve()
      for (const key of keys) {
        if (!front.kept.holds(key)) {
          grants.keptEnded(client, key)
        }
      }
    },
    restart() {
      grants.close()
      grants = makeGrants()
      grants.adopt(client, front.kept.list())
    },
    close() {
      grants.close()
    }
  }
}
