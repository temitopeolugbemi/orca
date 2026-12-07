// @orca-isolated-worker -- Real hook HTTP ingress, MCP mail reads and SQL turn attribution.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../agent-hooks/server/testing/server.test-fixtures'
import { botCliMailboxFixture } from './bot-cli-mailbox.test-fixture'
import { PANE_KEY, PTY_ID, TERMINAL_HANDLE } from './bot-cli-input.test-fixture'
import { createPtyWriteInput } from '../ipc/pty/ipc/write-input'
import { readBotTurn } from '../runtime/rpc/methods/orchestration/messaging/bot-turn-read'
import { botTurnFor } from './bot-turn-for'
import { botCliJournalReads } from './bot-cli-turn-journal'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { homeConnector, ownerAsker } from './bot-home-senders.test-fixture'
import {
  claudeInputScreen,
  MCP_SCREEN,
  PERMISSION_SCREEN
} from './bot-cli-input-screen.test-fixture'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let fixture: Awaited<ReturnType<typeof botCliMailboxFixture>>
let server: AgentHookServer
beforeEach(async () => {
  // Turn input state is per PTY id, which every fixture shares, so a prompt id must not carry over.
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliMailboxFixture({ initialPrompt: false })
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(fixture.root, 'hook-server') })
  server.setClaudePermissionHolds(fixture.runtime.terminalWorkerApprovals)
})
afterEach(async () => {
  server?.stop()
  await fixture?.close()
})

async function hook(payload: Record<string, unknown>) {
  const response = await postHookEvent(
    server,
    buildBody(
      {
        session_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        cwd: fixture.root,
        permission_mode: 'default',
        ...payload
      },
      { paneKey: PANE_KEY, tabId: PANE_KEY.split(':')[0], worktreeId: 'folder:w1' }
    )
  )
  expect(response.status).toBe(204)
}

const prompt = (text = 'Read Orca mail') =>
  hook({
    hook_event_name: 'UserPromptSubmit',
    prompt_id: '11111111-1111-4111-8111-111111111111',
    prompt: text
  })
// Captured before the fixture installs fake timers, so it waits in real time.
const realSetTimeout = globalThis.setTimeout

/** The CLI journal's file lock runs on the fixture's fake timers while its SQL reader opens on a
 *  worker in real time: advance fake time at most five times faster than real time, so the reader's
 *  fake-timer open deadline can't pass before the worker could answer. */
async function settled<T>(work: Promise<T>): Promise<T> {
  let done = false
  const tracked = work.finally(() => {
    done = true
  })
  tracked.catch(() => undefined)
  for (let step = 0; step < 1_200 && !done; step++) {
    await vi.advanceTimersByTimeAsync(50)
    await new Promise((resolve) => realSetTimeout(resolve, 10))
  }
  return tracked
}
const turn = () =>
  settled(readBotTurn(fixture.runtime, fixture.db, fixture.sessionId).then((read) => read.turn))
const actsFor = () =>
  settled(botTurnFor(fixture.runtime, fixture.sessionId, { verifiedSessionId: fixture.sessionId }))
const reads = () =>
  settled(botCliJournalReads(fixture.host, fixture.store.requireWritableRecord(fixture.sessionId)))
const read = (messageId: string) => settled(fixture.read(messageId))
const windowWrite = (data: string) =>
  createPtyWriteInput({ runtime: fixture.runtime }).writePtyInput({
    id: PTY_ID,
    data,
    inputKind: 'driving'
  })

async function expectUnstampedPrompt(data: string) {
  expect(await windowWrite(data)).toBe(true)
  await prompt()
  expect(await turn()).toMatchObject({
    askers: [{ kind: 'unknown' }],
    askedBy: [{ kind: 'unknown' }],
    typedByAnother: true
  })
  expect(await actsFor()).toBe('someone_else')
}

it('records a raw Claude prompt through hook ingress before its delivered mail is read', async () => {
  const observed = vi.spyOn(fixture.runtime.terminalWorkerApprovals, 'observe')
  const message = fixture.message()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fixture.write.mock.calls.some(([, text]) => text.includes(message.id))).toBe(true)
  await prompt()
  expect(observed.mock.calls.at(-1)?.[0].hostTurn).toBeUndefined()
  const answer = await read(message.id)
  expect(answer.isError).not.toBe(true)
  expect(fixture.db.getMessageById(message.id)?.read).toBe(1)
  const window = await settled((await reads()).operationWindow({ latestTurns: 1 }))
  expect(window.snapshot.items.map((item) => item.body)).toContainEqual(
    expect.objectContaining({
      kind: 'turn',
      turnId:
        'claude:cccccccc-cccc-4ccc-8ccc-cccccccccccc:turn:11111111-1111-4111-8111-111111111111'
    })
  )
  expect(await settled((await reads()).sendFingerprints())).toHaveLength(1)
})

it('attributes an owner typed raw CLI prompt to the owner', async () => {
  const input = createPtyWriteInput({ runtime: fixture.runtime })
  const text = 'Hello !@#$%^&*() café 日本語 🙂'
  expect(await input.writePtyInput({ id: PTY_ID, data: text, inputKind: 'driving' })).toBe(true)
  await prompt(text)
  expect(await turn()).toMatchObject({ typedByOwner: true, askers: [{ kind: 'owner' }] })
  expect(await actsFor()).toBe('owner')
})

it('leaves an SGR mouse report unstamped through raw hook ingress', async () => {
  await expectUnstampedPrompt('\u001b[<0;42;7M\u001b[<0;42;7m')
})

it('leaves a legacy mouse report unstamped through raw hook ingress', async () => {
  await expectUnstampedPrompt('\u001b[M !!')
})

it('leaves a DA1 reply unstamped through raw hook ingress', async () => {
  await expectUnstampedPrompt('\u001b[?1;2c')
})

it('leaves a kitty key unstamped through raw hook ingress', async () => {
  await expectUnstampedPrompt('\u001b[97;5u')
})

it('leaves a modifyOtherKeys key unstamped through raw hook ingress', async () => {
  await expectUnstampedPrompt('\u001b[27;3;97~')
})

it('leaves a control string unstamped when its payload crosses PTY write chunks', async () => {
  const data = `\u001b]52;c;${'a'.repeat(16 * 1024)}\u0007`
  expect(await settled(Promise.resolve(windowWrite(data)))).toBe(true)
  await expectUnstampedPrompt('\r')
})

it('attributes bracketed pasted text to the owner through raw hook ingress', async () => {
  expect(await windowWrite('\u001b[200~Pasted café\r\n日本語\u001b[201~')).toBe(true)
  await prompt('Pasted café\n日本語')
  expect(await turn()).toMatchObject({ typedByOwner: true, askedBy: [{ kind: 'owner' }] })
  expect(await actsFor()).toBe('owner')
})

it('keeps the owner stamp when Enter follows typed text', async () => {
  expect(await windowWrite('Owner prompt')).toBe(true)
  expect(await windowWrite('\r')).toBe(true)
  await prompt('Owner prompt')
  expect(await turn()).toMatchObject({ typedByOwner: true, askedBy: [{ kind: 'owner' }] })
  expect(await actsFor()).toBe('owner')
})

it('leaves a recalled prompt unstamped after Up and Enter alone', async () => {
  await expectUnstampedPrompt('\u001b[A\r')
})

it('does not stamp a digit answering an open hook approval', async () => {
  await hook({
    hook_event_name: 'PermissionRequest',
    tool_use_id: 'tool-dialog',
    tool_name: 'Bash'
  })
  expect(fixture.runtime.botCliApprovals.readOpenApprovals(PANE_KEY)).toHaveLength(1)
  expect(await windowWrite('1')).toBe(true)
  await hook({ hook_event_name: 'PostToolUse', tool_use_id: 'tool-dialog', tool_name: 'Bash' })
  expect(fixture.runtime.botCliApprovals.readOpenApprovals(PANE_KEY)).toHaveLength(0)
  await expectUnstampedPrompt('\r')
})

it('does not stamp a digit answering a trusted Claude permission screen', async () => {
  await fixture.screen(PERMISSION_SCREEN)
  expect(fixture.runtime.botCliApprovals.readOpenApprovals(PANE_KEY)).toHaveLength(0)
  expect(await windowWrite('4')).toBe(true)
  await fixture.screen(claudeInputScreen())
  await expectUnstampedPrompt('\r')
})

it('does not stamp text answering the trusted Claude MCP dialog', async () => {
  await fixture.screen(MCP_SCREEN)
  expect(await windowWrite(' ')).toBe(true)
  await fixture.screen(claudeInputScreen())
  await expectUnstampedPrompt('\r')
})

it('keeps owner typed ahead text while Claude is busy without a dialog', async () => {
  fixture.status('working')
  expect(await windowWrite('Next owner prompt')).toBe(true)
  await prompt('Next owner prompt')
  expect(await turn()).toMatchObject({ typedByOwner: true, askedBy: [{ kind: 'owner' }] })
  expect(await actsFor()).toBe('owner')
})

it('retains the owner stamp after typed text is deleted with Backspace', async () => {
  expect(await windowWrite('x')).toBe(true)
  expect(await windowWrite('\u007f')).toBe(true)
  await prompt('An unstamped prompt')
  expect(await turn()).toMatchObject({ typedByOwner: true, askedBy: [{ kind: 'owner' }] })
  expect(await actsFor()).toBe('owner')
})

it('attributes terminal send input to no one after a raw CLI prompt', async () => {
  const sent = await fixture.dispatcher.dispatch(
    {
      id: 'agent-input',
      authToken: '',
      method: 'terminal.send',
      params: { terminal: TERMINAL_HANDLE, text: 'Agent prompt', enter: false }
    },
    { caller: { kind: 'local-cli' } }
  )
  expect(sent).toMatchObject({ ok: true, result: { send: { accepted: true } } })
  await prompt()
  expect(await turn()).toMatchObject({
    askers: [{ kind: 'unknown' }],
    askedBy: [{ kind: 'unknown' }],
    typedByAnother: true
  })
  expect(await actsFor()).toBe('someone_else')
})

it('keeps an agent Enter stamp through the runtime write path', async () => {
  expect(await windowWrite('Owner draft')).toBe(true)
  const sent = await settled(
    fixture.dispatcher.dispatch(
      {
        id: 'agent-enter',
        authToken: '',
        method: 'terminal.send',
        params: { terminal: TERMINAL_HANDLE, enter: true }
      },
      { caller: { kind: 'local-cli' } }
    )
  )
  expect(sent).toMatchObject({ ok: true, result: { send: { accepted: true } } })
  await prompt()
  const window = await settled((await reads()).operationWindow({ latestTurns: 1 }))
  expect(window.snapshot.items.map((item) => item.body)).toContainEqual(
    expect.objectContaining({ kind: 'message', typedBy: { by: 'agent' } })
  )
  expect(await actsFor()).toBe('someone_else')
})

it('retains delivered mail provenance across a raw CLI prompt and MCP read', async () => {
  const connector = homeConnector(fixture)
  try {
    await connector.start({ ...ownerAsker, role: 'member', userId: 'USTRANGER' })
    await vi.advanceTimersByTimeAsync(10_000)
    const message = fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)[0]!
    expect(fixture.write.mock.calls.some(([, text]) => text.includes(message.id))).toBe(true)
    await prompt()
    expect(await turn()).toMatchObject({
      askedBy: [{ kind: 'person', userId: 'USTRANGER', role: 'member' }]
    })
    expect((await read(message.id)).isError).not.toBe(true)
    expect(await turn()).toMatchObject({
      askedBy: [{ kind: 'person', userId: 'USTRANGER', role: 'member' }]
    })
    expect(await actsFor()).toBe('someone_else')
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('keeps a delivered mail turn from acting for the owner after window input was staged first', async () => {
  const connector = homeConnector(fixture)
  try {
    await connector.start({ ...ownerAsker, role: 'member', userId: 'USTRANGER' })
    await vi.advanceTimersByTimeAsync(10_000)
    const input = createPtyWriteInput({ runtime: fixture.runtime })
    // The window's terminal answers Claude's queries through the same write path as typing.
    expect(
      await input.writePtyInput({ id: PTY_ID, data: '\u001b[?1;2c', inputKind: 'driving' })
    ).toBe(true)
    expect(await windowWrite('Owner draft')).toBe(true)
    const message = fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)[0]!
    await prompt(
      ` \tOrca mail: use mcp__orca__read_message with messageId for each: ${message.id}.\n`
    )
    expect((await turn()).askedBy).toEqual([
      expect.objectContaining({ kind: 'person', userId: 'USTRANGER', role: 'member' })
    ])
    expect((await read(message.id)).isError).not.toBe(true)
    expect((await turn()).askedBy).toEqual([
      expect.objectContaining({ kind: 'person', userId: 'USTRANGER', role: 'member' })
    ])
    expect(await actsFor()).toBe('someone_else')
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('keeps an owner prompt stamp when staged mail has a different pointer notice', async () => {
  const connector = homeConnector(fixture)
  try {
    await connector.start({ ...ownerAsker, role: 'member', userId: 'USTRANGER' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await windowWrite('Owner prompt')).toBe(true)
    await prompt('Owner prompt')
    expect((await turn()).askedBy).toEqual([
      expect.objectContaining({ kind: 'person', userId: 'USTRANGER', role: 'member' }),
      { kind: 'owner' }
    ])
    expect(await actsFor()).toBe('someone_else')
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('keeps agent stamps and owner mail provenance when a pointer drops window stamps', async () => {
  const connector = homeConnector(fixture)
  try {
    const sent = await fixture.dispatcher.dispatch(
      {
        id: 'agent-before-mail',
        authToken: '',
        method: 'terminal.send',
        params: { terminal: TERMINAL_HANDLE, text: 'Agent prompt', enter: false }
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(sent).toMatchObject({ ok: true, result: { send: { accepted: true } } })
    await connector.start()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await windowWrite('Owner draft')).toBe(true)
    const message = fixture.db.getAllMessagesForHandle(TERMINAL_HANDLE)[0]!
    await prompt(`Orca mail: use mcp__orca__read_message with messageId for each: ${message.id}.`)
    const window = await settled((await reads()).operationWindow({ latestTurns: 1 }))
    const bodies = window.snapshot.items.map((item) => item.body)
    expect(bodies).toContainEqual(
      expect.objectContaining({
        kind: 'message',
        asker: expect.objectContaining({ userId: 'UOWNER', role: 'owner' })
      })
    )
    expect(bodies).toContainEqual(
      expect.objectContaining({ kind: 'message', typedBy: { by: 'agent' } })
    )
    expect(bodies).not.toContainEqual(
      expect.objectContaining({ kind: 'message', typedBy: { by: 'host' } })
    )
    expect((await read(message.id)).isError).not.toBe(true)
    expect(await turn()).toMatchObject({ askedBy: [{ kind: 'unknown' }], typedByAnother: true })
    expect(await actsFor()).toBe('someone_else')
  } finally {
    connector.seam.dispose('connectors_disabled')
  }
})

it('makes a raw CLI prompt no Orca input stamped act for no one', async () => {
  await prompt()
  expect(await turn()).toMatchObject({ askers: [{ kind: 'unknown' }], typedByAnother: true })
  expect(await actsFor()).toBe('someone_else')
})

it('fails D2 closed when the live CLI turn journal becomes unreadable', async () => {
  const input = createPtyWriteInput({ runtime: fixture.runtime })
  expect(
    await input.writePtyInput({ id: PTY_ID, data: 'Owner prompt', inputKind: 'driving' })
  ).toBe(true)
  await prompt()
  expect(await actsFor()).toBe('owner')
  const point = vi
    .spyOn(fixture.host.deps.journalDatabase.readers, 'point')
    .mockRejectedValue(new Error('CLI journal unreadable'))
  try {
    await expect(turn()).rejects.toThrow('CLI journal unreadable')
    expect(await actsFor()).toBe('someone_else')
  } finally {
    // The fixture's close reads the journal too; only the assertions above see it unreadable.
    point.mockRestore()
  }
})

it('does not open the CLI journal from a raw Claude session seed', async () => {
  await hook({ hook_event_name: 'SessionStart', source: 'startup' })
  await expect(reads()).rejects.toThrow('CLI turn has no live prompt boundary')
})
