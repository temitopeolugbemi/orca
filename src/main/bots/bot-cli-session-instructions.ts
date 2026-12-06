import { mkdir, writeFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeFolder } from './bot-home'
import { botSessionPreamble } from './bot-preamble'
import { linkBotOwnSkills } from './bot-own-skills'
import { botLinkedSkillsFolder, linkedSkillProjects } from './bot-skill-projects'
import { mergeBotEffectiveSkillRepoIds } from './bot-project-runtime-env'
import { linkedSkillsSection } from '../native-chat/native-chat-skill-roots'
import { claudeDiscoveryOptions } from '../claude/structured/launch/claude-discovery-options'

function promptFile(sessionId: string): string {
  if (!isOrcaSessionId(sessionId)) {
    throw new Error('The bot CLI session ID is invalid.')
  }
  return join(getProfileUserDataPath(), 'bot-cli-prompts', `${sessionId}.md`)
}

export async function prepareBotCliSessionInstructions(
  runtime: OrcaRuntimeService,
  bot: Bot,
  record: AgentSessionRecord
): Promise<{ promptFile: string; additionalDirectories: string[] }> {
  const folder = botHomeFolder(bot)
  const store = runtime.requireStore()
  await linkBotOwnSkills(folder, { agent: 'claude' })
  const linked = await linkedSkillProjects(
    { skillProjects: mergeBotEffectiveSkillRepoIds(bot, store) },
    store.getRepos(),
    botLinkedSkillsFolder(bot.id)
  )
  const preamble = await botSessionPreamble([bot], {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    launchDirectory: folder,
    provider: record.provider
  })
  if (preamble === null) {
    throw new Error('The bot CLI session has no bot instructions.')
  }
  const skills = linkedSkillsSection(linked.projects, [])
  const instructions = skills ? `${preamble}\n\n${skills}` : preamble
  const path = promptFile(record.sessionId)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  // Keep multiline instructions out of the terminal's typed line and the OS argument budget.
  await writeFile(path, instructions, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
  const discovery = claudeDiscoveryOptions({ configuredArgs: [], linkedRoot: linked.root })
  return { promptFile: path, additionalDirectories: discovery.additionalDirectories }
}

export async function removeBotCliSessionInstructions(sessionId: string): Promise<void> {
  await rm(promptFile(sessionId), { force: true })
}
