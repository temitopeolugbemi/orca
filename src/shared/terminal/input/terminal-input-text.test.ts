import { expect, it } from 'vitest'
import { terminalInputHasText } from './terminal-input-text'

it('removes CSI keys reports and bracketed paste markers before classifying text', () => {
  expect(terminalInputHasText('\u001b[<0;42;7M\u001b[<0;42;7m')).toBe(false)
  expect(terminalInputHasText('\u001b[?1;2c\u001b[97;5u\u001b[27;3;97~')).toBe(false)
  expect(terminalInputHasText('\u001b[200~\u001b[201~')).toBe(false)
  expect(terminalInputHasText('\u001b[1;')).toBe(false)
})

it('consumes all three printable legacy mouse payload bytes', () => {
  expect(terminalInputHasText('\u001b[M !!')).toBe(false)
  expect(terminalInputHasText('\u001b[M !!x')).toBe(true)
})

it('removes OSC strings terminated by BEL or ST', () => {
  expect(terminalInputHasText('\u001b]0;Claude Code\u0007')).toBe(false)
  expect(terminalInputHasText('\u001b]52;c;YQ==\u001b\\')).toBe(false)
  expect(terminalInputHasText('\u001b]0;unfinished')).toBe(false)
})

it('removes DCS APC PM and SOS strings and SS3 and ESC sequences', () => {
  expect(terminalInputHasText('\u001bP1$r0m\u001b\\')).toBe(false)
  expect(terminalInputHasText('\u001b_Gi=1;data\u001b\\')).toBe(false)
  expect(terminalInputHasText('\u001b^message\u001b\\\u001bXmessage\u001b\\')).toBe(false)
  expect(terminalInputHasText('\u001bOA\u001bO1;5P\u001b=\u001b>\u001b(B')).toBe(false)
})

it('removes C0 controls and DEL without treating Enter or Backspace as text', () => {
  expect(terminalInputHasText('\u0000\u0001\b\t\n\r\u001b\u001f\u007f')).toBe(false)
  expect(terminalInputHasText('')).toBe(false)
})

it('keeps capitals symbols non-ASCII and pasted text between control sequences', () => {
  expect(terminalInputHasText('Hello !@#$%^&*() café 日本語 🙂')).toBe(true)
  expect(terminalInputHasText('\u001b[200~Pasted café\r\n日本語\u001b[201~')).toBe(true)
  expect(terminalInputHasText('\u001b[?1;2cX\u001b[<0;42;7M')).toBe(true)
})
