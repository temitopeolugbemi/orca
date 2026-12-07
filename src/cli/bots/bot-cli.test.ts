import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { dispatch, type HandlerContext } from '../dispatch/dispatch'
import { specPaths } from '../discovery/command-spec'
import { COMMAND_SPECS } from '../specs'
import { RuntimeClientError } from '../runtime/connection/types'

const SESSION = {
  sessionId: 'bot-cli-1',
  kind: 'cli',
  botId: 'bot-1',
  ptyId: 'bot-pty-1',
  terminal: 'term_bot_1',
  paneKey: 'bot-tab:bot-pane',
  startedAt: 1_000,
  endedAt: null,
  lease: 'live'
}
const TOOLS = { servers: ['orca'], appBound: false }
const STATUS = { ...SESSION, live: true, alerts: ['held-delivery'] }
const envelope = (result: unknown) => ({
  id: 'rpc-1',
  ok: true,
  result,
  _meta: { runtimeId: 'runtime-1' }
})
const call = vi.fn()

beforeEach(() => {
  call.mockReset().mockImplementation(async (method: string) => {
    if (method === 'bots.list') {
      return envelope({ bots: [{ id: 'bot-1', name: 'Scout', agent: 'claude' }] })
    }
    if (method === 'bots.cli.launch') {
      return envelope({
        ...SESSION,
        spawnToken: 'private-spawn-token',
        daemonInstance: 'private-daemon-nonce',
        token: 'private-token',
        tools: { ...TOOLS, token: 'private-tool-token' }
      })
    }
    if (method === 'bots.cli.status') {
      return envelope({ ...STATUS, spawnToken: 'private-spawn-token' })
    }
    if (method === 'bots.home.switch') {
      return envelope({ kind: 'cli', sessionId: 'bot-cli-1', token: 'private-token' })
    }
    throw new Error(`Unexpected method: ${method}`)
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

async function run(argv: string[]) {
  const parsed = parseArgs(argv, COMMAND_SPECS.flatMap(specPaths), COMMAND_SPECS)
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  await dispatch(parsed.commandPath, {
    flags: parsed.flags,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers use only client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: process.cwd(),
    json: parsed.flags.has('json')
  })
}

it.each(['bot-1', 'sCoUt'])(
  'launches the bot selected by %s and prints only public JSON',
  async (bot) => {
    await run(['bot', 'cli', 'launch', '--bot', bot, '--json'])

    expect(call.mock.calls).toEqual([['bots.list'], ['bots.cli.launch', { botId: 'bot-1' }]])
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toEqual(
      envelope({ ...SESSION, tools: TOOLS })
    )
  }
)

it('parses status flags and prints only the public status JSON', async () => {
  await run(['bot', 'cli', 'status', '--session=bot-cli-1', '--json'])

  expect(call.mock.calls).toEqual([['bots.cli.status', { sessionId: 'bot-cli-1' }]])
  expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toEqual(envelope(STATUS))
})

it('prints a launched bot CLI session and terminal in text mode', async () => {
  await run(['bot', 'cli', 'launch', '--bot', 'Scout'])

  expect(console.log).toHaveBeenCalledExactlyOnceWith(
    "Started Scout's CLI session: bot-cli-1\nTerminal: term_bot_1"
  )
})

it('prints bot CLI liveness, lease and alerts in text mode', async () => {
  await run(['bot', 'cli', 'status', '--session', 'bot-cli-1'])

  expect(console.log).toHaveBeenCalledExactlyOnceWith(
    'CLI session: bot-cli-1\nBot: bot-1\nTerminal: term_bot_1\nLive: yes\nLease: live\nAlerts: held-delivery'
  )
})

it('reports a bot CLI session that is not live without inventing an alert', async () => {
  call.mockResolvedValueOnce(envelope({ ...SESSION, live: false, lease: 'released', alerts: [] }))

  await run(['bot', 'cli', 'status', '--session', 'bot-cli-1'])

  expect(console.log).toHaveBeenCalledExactlyOnceWith(
    'CLI session: bot-cli-1\nBot: bot-1\nTerminal: term_bot_1\nLive: no\nLease: released\nAlerts: none'
  )
})

it.each(['bot-1', 'SCOUT'])(
  'switches the Home for %s to a CLI session and prints JSON',
  async (bot) => {
    await run(['bot', 'home', 'switch', '--bot', bot, '--session', 'bot-cli-1', '--json'])

    expect(call.mock.calls).toEqual([
      ['bots.list'],
      ['bots.home.switch', { botId: 'bot-1', home: { kind: 'cli', sessionId: 'bot-cli-1' } }]
    ])
    expect(JSON.parse(vi.mocked(console.log).mock.calls[0][0])).toEqual(
      envelope({ kind: 'cli', sessionId: 'bot-cli-1' })
    )
  }
)

it('prints the selected bot CLI Home in text mode', async () => {
  await run(['bot', 'home', 'switch', '--bot', 'Scout', '--session', 'bot-cli-1'])

  expect(console.log).toHaveBeenCalledExactlyOnceWith(
    "Switched Scout's Home to CLI session: bot-cli-1"
  )
})

it.each<[string, string[], string]>([
  ['launch', [], 'Missing required --bot'],
  ['launch', ['--bot'], '--bot requires a value; it was passed with none.'],
  ['launch', ['--bot='], 'Missing required --bot'],
  ['status', [], 'Missing required --session'],
  ['status', ['--session'], '--session requires a value; it was passed with none.'],
  ['status', ['--session='], 'Missing required --session']
])('refuses invalid %s arguments %j before RPC calls', async (command, flags, message) => {
  await expect(run(['bot', 'cli', command, ...flags])).rejects.toMatchObject({
    code: 'invalid_argument',
    message
  })
  expect(call).not.toHaveBeenCalled()
  expect(console.log).not.toHaveBeenCalled()
})

it.each<[string[], string]>([
  [['--session', 'bot-cli-1'], 'Missing required --bot'],
  [['--bot', '--session', 'bot-cli-1'], '--bot requires a value; it was passed with none.'],
  [['--bot=', '--session', 'bot-cli-1'], 'Missing required --bot'],
  [['--bot', 'Scout'], 'Missing required --session'],
  [['--bot', 'Scout', '--session'], '--session requires a value; it was passed with none.'],
  [['--bot', 'Scout', '--session='], 'Missing required --session']
])('refuses invalid Home switch arguments %j before RPC calls', async (flags, message) => {
  await expect(run(['bot', 'home', 'switch', ...flags])).rejects.toMatchObject({
    code: 'invalid_argument',
    message
  })
  expect(call).not.toHaveBeenCalled()
  expect(console.log).not.toHaveBeenCalled()
})

it('refuses an unknown bot before launch', async () => {
  await expect(run(['bot', 'cli', 'launch', '--bot', 'missing'])).rejects.toMatchObject({
    code: 'invalid_argument',
    message: 'No bot named missing'
  })
  expect(call.mock.calls).toEqual([['bots.list']])
})

it('rejects unknown flags through the existing command validator', async () => {
  await expect(run(['bot', 'cli', 'launch', '--bot', 'Scout', '--force'])).rejects.toMatchObject({
    code: 'invalid_argument'
  })
  expect(call).not.toHaveBeenCalled()
})

it.each<[string[], string]>([
  [['bot', 'cli', 'launch', '--bot', 'Scout'], 'bots.cli.launch'],
  [['bot', 'cli', 'status', '--session', 'bot-cli-1'], 'bots.cli.status'],
  [['bot', 'home', 'switch', '--bot', 'Scout', '--session', 'bot-cli-1'], 'bots.home.switch']
])('propagates an owner-only refusal for %j without retrying', async (args, method) => {
  const refusal = new RuntimeClientError(
    'invalid_argument',
    'Bot CLI sessions require the owner’s Orca app.'
  )
  const answer = call.getMockImplementation()!
  call.mockImplementation((called: string) => {
    if (called === method) {
      throw refusal
    }
    return answer(called)
  })

  await expect(run([...args, '--json'])).rejects.toBe(refusal)

  expect(call.mock.calls.filter(([called]) => called === method)).toHaveLength(1)
  expect(console.log).not.toHaveBeenCalled()
})
