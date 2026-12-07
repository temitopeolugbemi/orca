import type { TerminalMcpLaunch } from '../mcp-servers/terminal/terminal-mcp-delivery'
import type { botCliSessionCommand } from './bot-cli-session-command'

type Prepare = (
  launch: TerminalMcpLaunch & { env: Record<string, string>; envToDelete: string[] }
) => ReturnType<typeof botCliSessionCommand>
const preparations = new Map<string, Prepare>()

export function prepareBotCliSessionSpawn(paneKey: string, prepare: Prepare): () => void {
  if (preparations.has(paneKey)) {
    throw new Error('The bot CLI pane already has a pending launch.')
  }
  preparations.set(paneKey, prepare)
  return () => preparations.delete(paneKey)
}

export function takeBotCliSessionSpawn(paneKey: string | null | undefined): Prepare | undefined {
  const prepare = paneKey ? preparations.get(paneKey) : undefined
  if (paneKey) {
    preparations.delete(paneKey)
  }
  return prepare
}
