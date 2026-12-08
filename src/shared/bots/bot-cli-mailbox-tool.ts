export const BOT_CLI_MCP_SERVER = 'orca'
export const BOT_CLI_READ_TOOL = 'read_message'
export const BOT_CLI_REPLY_TOOL = 'reply_message'
export const BOT_CLI_ALLOWED_TOOL = 'mcp__orca__read_message'
export const BOT_CLI_MAILBOX_PATH = '/bot-cli-mailbox/mcp'

export type BotCliToolCaller = {
  botId: string
  sessionId: string
  grantKey: string
  daemonInstance: string
}

export function botCliMailboxNotice(messageIds: readonly string[]): string {
  return `\nOrca mail: use ${BOT_CLI_ALLOWED_TOOL} with messageId for each: ${messageIds.join(', ')}.\n`
}
