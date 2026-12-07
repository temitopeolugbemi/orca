import { botSessionRecord } from './bot-session-record'

export function botHomeMailbox(sessionId: string): string {
  const record = botSessionRecord(sessionId)
  if (record?.kind === 'cli') {
    if (!record.cli || record.cli.endedAt !== null) {
      throw new Error('bot_cli_home_unavailable')
    }
    return record.cli.terminal
  }
  return `orca_session_id:${sessionId}`
}
