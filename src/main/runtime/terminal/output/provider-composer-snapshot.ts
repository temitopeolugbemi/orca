import type { RuntimeTerminalProjection } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalCursorContext } from '../../../../shared/terminal/input/terminal-composer-draft'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'

export async function parseVisibleSnapshot(snapshot: {
  data: string
  cols: number
  rows: number
}): Promise<RuntimeTerminalProjection & { composerContext?: TerminalCursorContext }> {
  if (snapshot.data.length === 0) {
    return { lines: [] }
  }
  const emulator = new HeadlessEmulator({
    cols: snapshot.cols,
    rows: snapshot.rows,
    scrollback: 0
  })
  try {
    await emulator.write(`\x1b[2J\x1b[3J\x1b[H${snapshot.data}`)
    return {
      ...projectTerminalVisibleLines(emulator),
      composerContext: emulator.getCursorLineContext() ?? undefined
    }
  } finally {
    emulator.dispose()
  }
}
