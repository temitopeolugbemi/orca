import type { IncomingMessage, ServerResponse } from 'node:http'
import { BOT_CLI_MAILBOX_PATH } from '../../shared/bots/bot-cli-mailbox-tool'
import type { RelayToolPath } from './tool-relay/bot-tool-relay-grants'
import type { KeptRelayGrants } from './tool-relay/bot-tool-relay-kept-grants'
import { keptToolRuntime } from './tool-relay/kept-tool-grants'
import { RelayRefusal } from './tool-relay/bot-tool-relay-requests'

export function botCliMailboxTarget(url: string): RelayToolPath | null {
  return url === BOT_CLI_MAILBOX_PATH
    ? { scope: 'bot', credentialId: 'orca-mailbox', normalizeArrayItems: false }
    : null
}

export async function serveBotCliRelayMailbox(
  req: IncomingMessage,
  res: ServerResponse,
  kept: KeptRelayGrants,
  signal: AbortSignal
): Promise<void> {
  const runtime = keptToolRuntime()
  if (!runtime) {
    throw new RelayRefusal(503, 'Orca mailbox is not ready.')
  }
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
  const { serveBotCliMailbox } = await import('./bot-cli-mailbox-mcp')
  await serveBotCliMailbox(req, res, runtime, () => kept.ptyCallerOf(token), signal)
}
