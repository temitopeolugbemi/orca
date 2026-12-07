import type { PtyCreationDisposition } from '../../../shared/terminal/pty/lifecycle/pty-creation-disposition'
import {
  BOT_TOOLS_TOKEN_ENV,
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import {
  ptyToolGrantKey,
  type BotCliPtyMarker,
  type PtyToolGrant,
  type PtyToolGrantStatus
} from '../protocol/daemon-pty-tool-grant'
import type { DaemonToolRelayFront } from './daemon-tool-relay-front'
import { readToolRelayFrontKept } from './daemon-tool-relay-kept-grants'
import type { DaemonRequest } from '../protocol/daemon-rpc-contract'

type HeldPty = {
  key: string
  marker: BotCliPtyMarker
  grant: PtyToolGrant
  status: PtyToolGrantStatus
}

export class DaemonPtyToolGrants {
  private readonly ptys = new Map<string, HeldPty>()

  constructor(private readonly front: DaemonToolRelayFront | null) {}

  answer(
    request: DaemonRequest,
    client: { authenticatedPairEstablished: boolean } | undefined
  ): object | undefined {
    if (request.type !== 'ptyToolGrantStatus' && request.type !== 'ptyToolGrantForget') {
      return
    }
    if (!client?.authenticatedPairEstablished) {
      throw new Error('Terminal client is not authenticated.')
    }
    const { ptyId, sessionId, spawnToken } = request.payload
    if (
      ![ptyId, sessionId, spawnToken].every(
        (value) => typeof value === 'string' && value.length > 0 && value.length <= 512
      )
    ) {
      throw new Error('Invalid PTY tool grant identity.')
    }
    if (request.type === 'ptyToolGrantForget') {
      this.forget(ptyId, sessionId, spawnToken)
      return {}
    }
    return this.status(ptyId, sessionId, spawnToken)
  }

  begin(ptyId: string, grant: PtyToolGrant, env: Record<string, string> | undefined): HeldPty {
    const kept = readToolRelayFrontKept(grant.kept)
    if (
      !this.front ||
      grant.daemonInstance !== this.front.daemonInstance ||
      !grant.sessionId ||
      !grant.spawnToken ||
      !kept ||
      kept.grants.length !== 1 ||
      kept.caller !== undefined ||
      env?.[ORCA_AGENT_SESSION_ID_ENV] !== grant.sessionId ||
      env?.[ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV] !== grant.spawnToken ||
      env?.[BOT_TOOLS_TOKEN_ENV] !== kept.grants[0]?.token ||
      this.ptys.has(ptyId)
    ) {
      throw new Error('Bot CLI tool grant does not match this terminal launch.')
    }
    const held: HeldPty = {
      key: ptyToolGrantKey(ptyId, grant.spawnToken),
      marker: env?.ORCA_PANE_KEY ? { paneKey: env.ORCA_PANE_KEY } : {},
      grant,
      status: { state: 'launching' }
    }
    if (!this.front.kept.keep(held.key, grant.sessionId, kept)) {
      throw new Error('The terminal daemon could not retain the bot tool grant.')
    }
    this.ptys.set(ptyId, held)
    return held
  }

  disposition(ptyId: string, held: HeldPty, disposition: PtyCreationDisposition): void {
    if (disposition.kind === 'no-fork') {
      this.end(ptyId, held)
    } else if (disposition.kind === 'unknown') {
      held.status = { state: 'unknown' }
    } else {
      void disposition.completion.then(() => this.end(ptyId, held))
    }
  }

  async started(
    ptyId: string,
    held: HeldPty,
    result: {
      isNew: boolean
      pid: number | null
      incarnationId: string
    }
  ): Promise<string> {
    if (!result.isNew || !result.pid) {
      throw new Error('Bot CLI tool grants require a fresh terminal process.')
    }
    const processStartTimeMs = await readProcessStartTimeMs(result.pid)
    if (this.ptys.get(ptyId) !== held) {
      throw new Error('The bot CLI terminal ended before its grant was confirmed.')
    }
    held.status = {
      state: 'running',
      pid: result.pid,
      processStartTimeMs,
      incarnationId: result.incarnationId
    }
    return held.key
  }

  marker(ptyId: string): BotCliPtyMarker | undefined {
    return this.ptys.get(ptyId)?.marker
  }

  status(ptyId: string, sessionId: string, spawnToken: string): PtyToolGrantStatus {
    const held = this.ptys.get(ptyId)
    if (!held) {
      return { state: 'gone' }
    }
    if (held.grant.sessionId !== sessionId || held.grant.spawnToken !== spawnToken) {
      return { state: 'mismatch' }
    }
    return held.status
  }

  forget(ptyId: string, sessionId: string, spawnToken: string): void {
    const held = this.ptys.get(ptyId)
    if (held?.grant.sessionId === sessionId && held.grant.spawnToken === spawnToken) {
      this.front?.forgetKept(held.key)
    }
  }

  private end(ptyId: string, held: HeldPty): void {
    if (this.ptys.get(ptyId) !== held) {
      return
    }
    this.ptys.delete(ptyId)
    this.front?.forgetKept(held.key)
  }
}
