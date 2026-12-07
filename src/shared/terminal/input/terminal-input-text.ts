const TERMINAL_CONTROLS = new RegExp(
  // Mouse payloads and control strings must be consumed before their printable bytes can count.
  String.raw`\u001b(?:\][\s\S]*?(?:\u0007|\u001b\\|$)|[PX^_][\s\S]*?(?:\u001b\\|$)|\[M[\s\S]{0,3}|\[[0-?]*[ -/]*(?:[@-~]|$)|O[0-?]*[ -/]*(?:[@-~]|$)|[ -/]*[0-~])|[\u0000-\u001f\u007f]`,
  'g'
)

export function terminalInputHasText(data: string): boolean {
  return data.replace(TERMINAL_CONTROLS, '').length > 0
}
