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

const prompt = () =>
  hook({
    hook_event_name: 'UserPromptSubmit',
    prompt_id: '11111111-1111-4111-8111-111111111111',
    prompt: 'Read Orca mail'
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
  expect(
    await input.writePtyInput({ id: PTY_ID, data: 'Owner prompt', inputKind: 'driving' })
  ).toBe(true)
  await prompt()
  expect(await turn()).toMatchObject({ typedByOwner: true, askers: [{ kind: 'owner' }] })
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
    await prompt()
    expect((await turn()).askedBy).toContainEqual(
      expect.objectContaining({ kind: 'person', userId: 'USTRANGER', role: 'member' })
    )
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
