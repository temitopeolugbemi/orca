import type { BotCliPtyMarker } from '../../daemon/protocol/daemon-pty-tool-grant'
import type { DaemonCreateOrAttachResult } from '../../daemon/protocol/daemon-create-or-attach-result'
import type { IPtyProvider, PtySpawnOptions } from './provider-contract'

export class BotCliPtyMarkers {
  private readonly markers = new Map<string, BotCliPtyMarker>()

  read = (): ReadonlyMap<string, BotCliPtyMarker> => this.markers
  clear = (): void => this.markers.clear()

  sync = (ptyId: string, marker: BotCliPtyMarker | null | undefined): void => {
    if (marker) {
      this.markers.set(ptyId, marker)
    } else if (marker === null) {
      this.markers.delete(ptyId)
    }
  }
}

export function botCliMarkerForSpawn(result: DaemonCreateOrAttachResult, opts: PtySpawnOptions) {
  if (result.botCli) {
    return result.botCli
  }
  if (opts.ptyToolGrant) {
    return { paneKey: opts.paneKey ?? opts.env?.ORCA_PANE_KEY }
  }
  return result.isNew ? null : result.botCli
}

export function collectBotCliPtyMarkers(providers: readonly IPtyProvider[]) {
  return new Map(providers.flatMap((provider) => [...(provider.getBotCliPtyMarkers?.() ?? [])]))
}
