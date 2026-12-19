const RULE = '─'.repeat(80)
const DASHED_RULE = '╌'.repeat(80)
const HEADER = [
  ' ▐▛███▛█   Claude Code v2.1.337',
  '▝▜██████▀  Opus 5.5 with xhigh effort · Claude Max',
  ' ▝▝   ▝▝   ~/fixture/project · /rc'
]

// Captured Claude Code 2.1.337 screens; paths, server names and commands are neutral replacements.
export const CLAUDE_2_1_337_SCREENS = {
  idle: [
    ...HEADER,
    RULE,
    '❯\u00a0\x1b[2mTry "fix typecheck errors"\x1b[22m',
    RULE,
    '  ⏸ manual mode on · ← 1 agent'
  ],
  idleWithSuggestion: [
    ...HEADER,
    RULE,
    '❯\u00a0\x1b[2mdrop it\x1b[22m',
    RULE,
    '  ⏸ manual mode on · ← 1 agent'
  ],
  idleWithColourSuggestion: [
    ...HEADER,
    RULE,
    '❯\u00a0\x1b[38;2;110;113;113mdrop it\x1b[39m',
    RULE,
    '  ⏸ manual mode on · ← 1 agent'
  ],
  idleWithRecap: [
    '✻ Cooked for 2s · done 6:07 PM',
    '\x1b[2m※ recap: Goal: live-test Orca mail routing after /clear and restart. Three',
    '  check messages read; the one question got its reply, 7, and the two',
    '  status notes needed none. Next action: wait for the next Orca mail. (turn',
    '  off recaps in /config)\x1b[22m',
    '─'.repeat(75),
    '❯\u00a0',
    '─'.repeat(75),
    '  ⏸ manual mode on · ← 1 agent'
  ],
  mcp: [
    '─'.repeat(120),
    '  20 new MCP servers found in this project',
    '  Select any you wish to enable.',
    '  MCP servers may execute code or access system resources. All tool calls require approval. Learn more in the MCP',
    '  documentation.',
    '  ❯ [✔] notes',
    '    [✔] reference',
    '    [✔] search',
    '    [✔] records',
    '  ↓ [✔] files',
    '       Enable selected',
    ' Space to select · Esc to reject all'
  ],
  permission: [
    ...HEADER,
    '❯ Read fixture notes.',
    '  Did not run 1 call',
    '  ⎿  $ cat fixture.txt',
    '  ⎿  Not run · permission denied',
    '     │ Reason: PreToolUse:Bash hook error: approval required',
    '⏺ Reading fixture notes.',
    '  · summary',
    '⏺ Running 1 shell command…',
    '  ⎿  $ cat fixture.txt',
    RULE,
    ' Bash command',
    ' Read fixture notes',
    DASHED_RULE,
    ' cat fixture.txt',
    DASHED_RULE,
    ' Do you want to proceed?',
    ' ❯ 1. Yes',
    '   2. Yes, and don’t ask again for: cat *',
    '   3. Yes, and switch to auto mode · auto mode handles these prompts for you',
    '   4. No',
    ' Esc to cancel · Tab to amend · ctrl+x r to report unwanted prompt'
  ]
}

export function capturedClaudeScreen(kind: keyof typeof CLAUDE_2_1_337_SCREENS): string {
  const rows = CLAUDE_2_1_337_SCREENS[kind]
  const promptRow = rows.findIndex((row) => row.startsWith('❯\u00a0'))
  return `${rows.join('\r\n')}\x1b[${promptRow === -1 ? rows.length : promptRow + 1};3H`
}
