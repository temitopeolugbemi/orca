// @orca-isolated-worker -- Trust writes stay inside the fixture's temporary account and folders.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import { launchBotCliSession } from './bot-cli-session'
import * as instructions from './bot-cli-session-instructions'

let fixture: Awaited<ReturnType<typeof botCliSessionFixture>>
let directories: string[]
beforeEach(async () => {
  fixture = await botCliSessionFixture()
  directories = [
    join(fixture.root, 'bot-linked-skills', fixture.bot.id),
    join(fixture.root, 'another skill directory')
  ]
  await mkdir(directories[1]!)
  const prepare = instructions.prepareBotCliSessionInstructions
  vi.spyOn(instructions, 'prepareBotCliSessionInstructions').mockImplementation(
    async (...args) => ({
      ...(await prepare(...args)),
      additionalDirectories: directories
    })
  )
})
afterEach(async () => {
  await fixture?.close()
})

it('trusts exactly the bot folder and every add-dir in the selected account before CLI spawn', async () => {
  fixture.settings.agentWorkspaceTrustEnabled = true
  const otherConfig = join(fixture.root, 'unselected-account.json')
  const original = '{"projects":{}}\n'
  await writeFile(otherConfig, original)
  await launchBotCliSession(fixture.context, fixture.bot.id)
  const launch = fixture.launches[0]!
  expect(launch.args.slice(launch.args.indexOf('--add-dir'))).toEqual([
    '--add-dir',
    directories[0],
    '--add-dir',
    directories[1]
  ])
  const trusted = JSON.parse(launch.configAtSpawn)
  expect(trusted).toEqual({
    projects: {
      [fixture.folder.replaceAll('\\', '/')]: { hasTrustDialogAccepted: true },
      [directories[0]!.replaceAll('\\', '/')]: { hasTrustDialogAccepted: true },
      [directories[1]!.replaceAll('\\', '/')]: { hasTrustDialogAccepted: true }
    }
  })
  expect(await readFile(otherConfig, 'utf8')).toBe(original)
})

it('skips bot folder and all add-dir trust writes when automatic trust is off', async () => {
  fixture.settings.agentWorkspaceTrustEnabled = false
  await launchBotCliSession(fixture.context, fixture.bot.id)
  const launch = fixture.launches[0]!
  expect(launch.args.filter((arg) => arg === '--add-dir')).toHaveLength(2)
  expect(launch.configAtSpawn).toBe('{"projects":{}}\n')
  expect(await readFile(fixture.accountConfig, 'utf8')).toBe('{"projects":{}}\n')
})
