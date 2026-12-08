// @orca-isolated-worker -- This suite owns a temporary session database.
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import { launchBotCliSession } from './bot-cli-session'
import { readBotCliSessionStatus } from './bot-cli-session-status'
import { botOfCaller, botOfToken } from './bot-of-caller'
import { botSessionInstructions } from './bot-session-instructions'
import { linkedSkillProjects, botLinkedSkillsFolder } from './bot-skill-projects'
import { claudeBotSessionOptions } from '../claude/structured/launch/claude-bot-session-options'
import { claudeDiscoveryOptions } from '../claude/structured/launch/claude-discovery-options'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { OrchestrationRequestEvidence } from '../../cli/orchestration/identity/orchestration-compatibility-envelope'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { ORCHESTRATION_CALLER_METHODS } from '../runtime/rpc/methods/orchestration/caller-show'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import * as processIdentity from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { BOT_CLI_MAIL_REPLY_INSTRUCTIONS } from './bot-cli-session-instructions'

let fixture: Awaited<ReturnType<typeof botCliSessionFixture>>
beforeEach(async () => {
  fixture = await botCliSessionFixture()
})
afterEach(async () => {
  await fixture?.close()
})

it('resolves an orca call from the PTY environment to its bot session', async () => {
  const begin = fixture.keeper.begin.bind(fixture.keeper)
  vi.spyOn(fixture.keeper, 'begin').mockImplementation((ptyId, grant, env) => {
    expect(env?.ORCA_AGENT_SESSION_ID).toBe(grant.sessionId)
    return begin(ptyId, grant, env)
  })
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const { env, envToDelete } = fixture.launches[0]!
  expect(env.ORCA_AGENT_SESSION_ID).toBe(launched.sessionId)
  expect(env.ORCA_AGENT_SESSION_SPAWN_TOKEN).toBe(
    fixture.store.getRecord(launched.sessionId)!.lease.ownerProcess!.spawnToken
  )
  expect(env.ORCA_STRUCTURED_SESSION).toBeUndefined()
  expect(envToDelete).not.toContain('ORCA_AGENT_SESSION_ID')
  expect(envToDelete).not.toContain('ORCA_AGENT_SESSION_SPAWN_TOKEN')
  expect(envToDelete).not.toContain('ORCA_BOT_TOOLS_TOKEN')
  expect(envToDelete).toContain('UNRELATED_SECRET')
  expect(botOfCaller(fixture.runtime, env.ORCA_AGENT_SESSION_ID, undefined)?.id).toBe(
    fixture.bot.id
  )
  expect(botOfToken(fixture.runtime, env.ORCA_BOT_TOOLS_TOKEN, undefined)).toEqual({
    kind: 'bot',
    bot: fixture.bot
  })
  expect(botOfCaller(fixture.runtime, env.ORCA_AGENT_SESSION_ID, 'paired-client')).toBeNull()
  const db = new OrchestrationDb(':memory:')
  vi.spyOn(fixture.runtime, 'getOrchestrationDb').mockReturnValue(db)
  try {
    const dispatcher = new RpcDispatcher({
      runtime: fixture.runtime,
      methods: ORCHESTRATION_CALLER_METHODS
    })
    const envelope = new OrchestrationRequestEvidence(env).envelopeFor('orchestration.callerShow', {
      remote: false,
      mutation: false,
      requestId: undefined
    })
    const request = { id: 'caller', authToken: '', method: 'orchestration.callerShow', ...envelope }
    const caller = {
      caller: { kind: 'local-cli' as const },
      callerScope: { kind: 'owner' as const }
    }
    await expect(dispatcher.dispatch(request, caller)).resolves.toMatchObject({
      ok: true,
      result: {
        caller: { orcaSessionId: `orca_session_id:${launched.sessionId}`, live: true },
        terminal: false
      }
    })
    await fixture.runtime.onPtyExit(launched.ptyId, 0, undefined, { hostExitConfirmed: true })
    await expect(dispatcher.dispatch({ ...request, id: 'ended' }, caller)).resolves.toMatchObject({
      ok: false
    })
  } finally {
    db.close()
  }
})

it('delivers the same preamble and skills as a fresh chat for the bot', async () => {
  const ownSkill =
    '---\nname: own-review\ndescription: Review changes\n---\nRead every changed file.\n'
  const linkedSkill =
    '---\nname: project-review\ndescription: Review the project\n---\nCheck project conventions.\n'
  await mkdir(join(fixture.folder, 'skills', 'own-review'), { recursive: true })
  await writeFile(join(fixture.folder, 'skills', 'own-review', 'SKILL.md'), ownSkill)
  const project = join(fixture.root, 'project')
  await mkdir(join(project, '.claude', 'skills', 'project-review'), { recursive: true })
  await writeFile(join(project, '.claude', 'skills', 'project-review', 'SKILL.md'), linkedSkill)
  fixture.repos.push({
    id: 'project',
    path: project,
    displayName: 'Project',
    badgeColor: 'blue',
    addedAt: 1
  })
  fixture.bot.skillProjects = ['project']
  await writeFile(
    join(fixture.folder, 'SOUL.md'),
    `Read sources before answering.\n${'Long instructions.\n'.repeat(2048)}`
  )
  await writeFile(
    join(fixture.folder, 'MEMORY.md'),
    Array.from({ length: 201 }, (_, i) => `Memory line ${i + 1}`).join('\n')
  )
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const { args } = fixture.launches[0]!
  expect(args.indexOf('--append-system-prompt-file')).toBeGreaterThan(0)
  const promptPath = args[args.indexOf('--append-system-prompt-file') + 1]!
  const instructions = await readFile(promptPath, 'utf8')
  expect(instructions).toContain('Read sources before answering.')
  expect(instructions).toContain('Memory line 200')
  expect(instructions).not.toContain('Memory line 201')
  expect(instructions.length).toBeGreaterThan(32767)
  expect(args.join(' ')).not.toContain('Long instructions.')
  await expect(
    readFile(join(fixture.folder, '.claude', 'skills', 'own-review', 'SKILL.md'), 'utf8')
  ).resolves.toBe(ownSkill)
  const linkedRoot = join(fixture.root, 'bot-linked-skills', fixture.bot.id)
  expect(args.slice(args.indexOf('--add-dir'))).toEqual(['--add-dir', linkedRoot])
  await expect(
    readFile(join(linkedRoot, '.claude', 'skills', 'project-review', 'SKILL.md'), 'utf8')
  ).resolves.toBe(linkedSkill)
  const linked = await linkedSkillProjects(
    fixture.bot,
    fixture.repos,
    botLinkedSkillsFolder(fixture.bot.id)
  )
  const record = fixture.store.getRecord(launched.sessionId)!
  const chat = await claudeBotSessionOptions(
    {
      instructions: (skills) =>
        botSessionInstructions(
          { launched: () => {}, linkedSkillsLaunched: () => {} },
          [fixture.bot],
          { ...record, instructionsEachStart: false },
          fixture.folder,
          skills
        )
    },
    linked.projects,
    SessionMcpTools.none,
    { mcpConfig: false }
  )
  expect(instructions.endsWith(`\n\n${BOT_CLI_MAIL_REPLY_INSTRUCTIONS}`)).toBe(true)
  expect(chat.systemPrompt).toEqual({
    type: 'preset',
    preset: 'claude_code',
    append: instructions.slice(0, -`\n\n${BOT_CLI_MAIL_REPLY_INSTRUCTIONS}`.length)
  })
  expect(JSON.stringify(chat.systemPrompt)).not.toContain('mcp__orca__reply_message')
  expect(
    claudeDiscoveryOptions({ configuredArgs: [], linkedRoot: linked.root }).additionalDirectories
  ).toEqual([linkedRoot])
})

it('reserves before spawn and proves a process lease reported by status', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  expect(fixture.launches[0]!.leaseAtSpawn).toBe('reserved')
  const record = fixture.store.getRecord(launched.sessionId)!
  expect(record.lease).toMatchObject({
    claimStatus: 'live',
    ownerProcess: { hostId: fixture.store.hostId, pid: 43121, processStartTimeMs: 1796590000000 }
  })
  expect(launched.lease).toBe('live')
  const status = await readBotCliSessionStatus(fixture.context, launched.sessionId)
  expect(status).toMatchObject({ live: true, lease: 'live' })
  expect(JSON.stringify(status)).not.toContain(record.lease.ownerProcess!.spawnToken)
})

it('releases the lease and removes instructions on explicit terminal close', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  fixture.runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    stopAndWait: async () => true
  })
  await expect(fixture.runtime.closeTerminal(launched.terminal)).resolves.toMatchObject({
    ptyKilled: true
  })
  expect(fixture.store.getRecord(launched.sessionId)!.lease.claimStatus).toBe('released')
  await expect(readBotCliSessionStatus(fixture.context, launched.sessionId)).resolves.toMatchObject(
    {
      live: false,
      lease: 'released',
      endedAt: expect.any(Number)
    }
  )
  await expect(
    access(join(fixture.root, 'bot-cli-prompts', `${launched.sessionId}.md`))
  ).rejects.toThrow()
})

it('keeps the lease when explicit close cannot certify process death', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  fixture.runtime.setPtyController({
    write: () => true,
    kill: () => false,
    getForegroundProcess: async () => 'claude',
    stopAndWait: async () => false
  })
  await expect(fixture.runtime.closeTerminal(launched.terminal)).resolves.toMatchObject({
    ptyKilled: false
  })
  expect(fixture.store.getRecord(launched.sessionId)!).toMatchObject({
    lease: { claimStatus: 'live' },
    cli: { endedAt: null }
  })
  await expect(
    access(join(fixture.root, 'bot-cli-prompts', `${launched.sessionId}.md`))
  ).resolves.toBeUndefined()
})

it('keeps a reservation after an ambiguous dispatched launch failure', async () => {
  vi.spyOn(fixture.runtime, 'createTerminal').mockImplementation(async (_worktree, options) => {
    options?.onPtySpawnDispatched?.()
    throw new Error('Spawn reply lost')
  })
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow(
    'Spawn reply lost'
  )
  const [record] = fixture.store.listRecords()
  expect(record).toMatchObject({ lease: { claimStatus: 'reserved' }, cli: { endedAt: null } })
  await expect(
    access(join(fixture.root, 'bot-cli-prompts', `${record!.sessionId}.md`))
  ).resolves.toBeUndefined()
})

it('does not revive a lease when the PTY exits during process proof', async () => {
  vi.spyOn(processIdentity, 'readProcessStartTimeMs').mockImplementationOnce(async () => {
    const [record] = fixture.store.listRecords()
    await fixture.runtime.onPtyExit(record!.cli!.ptyId, 0, undefined, { hostExitConfirmed: true })
    return 1796590000000
  })
  await expect(launchBotCliSession(fixture.context, fixture.bot.id)).rejects.toThrow()
  const [record] = fixture.store.listRecords()
  expect(record).toMatchObject({
    lease: { claimStatus: 'released' },
    cli: { endedAt: expect.any(Number) }
  })
})
