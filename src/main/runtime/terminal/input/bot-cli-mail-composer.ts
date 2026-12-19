import {
  COMPOSER_FRAME_LINE,
  readTerminalComposerTypedText,
  type TerminalCursorContext
} from '../../../../shared/terminal/input/terminal-composer-draft'

export function readBotCliMailComposerText(
  context: TerminalCursorContext | null | undefined
): string | null {
  const draft = readTerminalComposerTypedText(context)
  if (
    draft === null ||
    !context ||
    context.defaultForegroundAfterCursor === undefined ||
    !context.defaultForegroundRowsBelow
  ) {
    return draft
  }
  const frame = context.rowsBelow.findIndex((row) => COMPOSER_FRAME_LINE.test(row.trim()))
  if (
    frame === -1 ||
    context.defaultForegroundAfterCursor.trim() ||
    context.defaultForegroundRowsBelow.slice(0, frame).some((row) => row.trim())
  ) {
    return draft
  }
  const prompt = context.rows.at(-1)?.match(/^\s*❯[ \u00a0]/)?.[0]
  if (prompt && context.cursorColumn === prompt.length) {
    return ''
  }
  // A coloured completion after the cursor cannot erase the owner's prefix before it.
  return readTerminalComposerTypedText({
    ...context,
    afterCursor: '',
    typedRowsBelow: context.typedRowsBelow.map((row, index) => (index < frame ? '' : row))
  })
}
