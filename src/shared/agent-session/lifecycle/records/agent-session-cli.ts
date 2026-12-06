export const CLI_AGENT_SESSION_RECORD_SCHEMA_VERSION = 3 as const

export type AgentSessionKindFields = {
  schemaVersion: 2 | typeof CLI_AGENT_SESSION_RECORD_SCHEMA_VERSION
  kind?: 'chat' | 'cli'
  cli?: AgentSessionCli
}

export type AgentSessionCli = {
  daemonInstance?: string
  spawnToken?: string
  botId: string
  ptyId: string
  terminal: string
  paneKey: string
  startedAt: number
  endedAt: number | null
}

export function isAgentSessionCli(value: unknown): value is AgentSessionCli {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const cli = value as Partial<AgentSessionCli>
  return (
    (cli.daemonInstance === undefined ||
      (typeof cli.daemonInstance === 'string' &&
        cli.daemonInstance.length > 0 &&
        cli.daemonInstance.length <= 512)) &&
    (cli.spawnToken === undefined ||
      (typeof cli.spawnToken === 'string' &&
        cli.spawnToken.length > 0 &&
        cli.spawnToken.length <= 512)) &&
    [cli.botId, cli.ptyId, cli.terminal, cli.paneKey].every(
      (id) => typeof id === 'string' && id.length > 0 && id.length <= 512
    ) &&
    Number.isSafeInteger(cli.startedAt) &&
    (cli.startedAt as number) >= 0 &&
    (cli.endedAt === null ||
      (Number.isSafeInteger(cli.endedAt) && (cli.endedAt as number) >= (cli.startedAt as number)))
  )
}

export function isStoredAgentSessionKind(record: Record<string, unknown>): boolean {
  if (record.kind === 'cli') {
    return (
      record.schemaVersion === CLI_AGENT_SESSION_RECORD_SCHEMA_VERSION &&
      isAgentSessionCli(record.cli)
    )
  }
  return (
    record.schemaVersion === 2 &&
    (record.kind === undefined || record.kind === 'chat') &&
    record.cli === undefined
  )
}
