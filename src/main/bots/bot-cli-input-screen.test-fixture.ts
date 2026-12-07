const RULE = '\u2500'.repeat(80)

// Dialog and idle rows follow the recorded Claude screens; names and commands are fixture data.
export const MCP_SCREEN = [
  RULE,
  '  20 new MCP servers found in this project',
  '  Select any you wish to enable.',
  '  MCP servers may execute code or access system resources. All tool calls require approval.',
  '  \u276f [\u2714] notes',
  '    [\u2714] search',
  '       Enable selected',
  ' Space to select \u00b7 Esc to reject all'
]
export const PERMISSION_SCREEN = [
  RULE,
  ' Bash command',
  ' Read fixture notes',
  '\u254c'.repeat(80),
  ' printf fixture',
  '\u254c'.repeat(80),
  ' Do you want to proceed?',
  ' \u276f 1. Yes',
  '   2. Yes, and do not ask again for: printf *',
  '   3. Yes, and switch to auto mode',
  '   4. No',
  ' Esc to cancel \u00b7 Tab to amend \u00b7 ctrl+x r to report unwanted prompt'
]
export const TRUST_SCREEN = [
  RULE,
  'Do you trust the files in this folder?',
  '/fixture/bot',
  '\u276f 1. Yes, I trust this folder',
  '  2. No, exit',
  'Enter to select \u00b7 Esc to cancel'
]
export const UNKNOWN_SCREEN = [
  RULE,
  'Choose a connection profile',
  RULE,
  '\u276f Use profile',
  '  Edit profile',
  RULE,
  '\x1b[4;3H'
]

export function claudeInputScreen(text = '', title = true): string {
  const first = `\u276f\u00a0${text}`
  return `${title ? '\x1b]0;\u2733 Claude Code\x07' : ''}\x1b[25;1H${RULE}\r\n${first}\r\n${RULE}\r\n  \u23f8 manual mode on\x1b[26;${first.length + 1}H`
}
