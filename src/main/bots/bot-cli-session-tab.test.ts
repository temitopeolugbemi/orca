// @orca-isolated-worker -- Bot launch through the shared reveal and persisted tab layout.
import { afterEach, expect, it } from 'vitest'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import { launchBotCliSession } from './bot-cli-session'
import { getDefaultWorkspaceSession } from '../../shared/orca-profiles/constants'
import { applyCommandToSession } from '../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { RuntimeNotifier } from '../runtime/client/events/runtime-notifier-contract'

let fixture: Awaited<ReturnType<typeof botCliSessionFixture>>
afterEach(async () => {
  await fixture?.close()
})

it('creates a bot CLI tab without activation or owner focus and keeps its saved pane identity', async () => {
  const initial = applyCommandToSession('local', getDefaultWorkspaceSession(), {
    type: 'createTerminalTab',
    workspace: 'folder:w1',
    tabId: 'existing-bot-tab',
    leafId: '11111111-1111-4111-8111-111111111111'
  })
  expect(initial.value.ok).toBe(true)
  let saved = initial.session!
  saved.tabGroups!['folder:w1']![0]!.activeTabId = 'existing-bot-tab'
  const selection = ['existing-bot-tab']
  let revealed: Parameters<NonNullable<RuntimeNotifier['revealTerminalSession']>>[1] | undefined
  fixture = await botCliSessionFixture({
    reveal: async (workspace, options) => {
      revealed = options
      const change = applyCommandToSession('local', saved, {
        type: 'createTerminalTab',
        workspace,
        tabId: options.tabId!,
        leafId: options.leafId!,
        adopt: { ptyId: options.ptyId }
      })
      if (!change.value.ok || !change.session) {
        throw new Error('Bot tab was not created')
      }
      saved = change.session
      return { tabId: options.tabId! }
    }
  })
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  const [tabId, leafId] = launched.paneKey.split(':')
  expect(revealed).toMatchObject({
    ptyId: launched.ptyId,
    tabId,
    leafId,
    activate: false,
    surfaceOwner: false
  })
  expect(revealed?.presentation).not.toBe('focused')
  expect(revealed?.focus).not.toBe(true)
  expect(revealed?.agentLaunchViewer).toBeUndefined()
  expect(saved.tabsByWorktree['folder:w1']!.map((tab) => tab.id)).toEqual([
    'existing-bot-tab',
    tabId
  ])
  expect(saved.tabGroups!['folder:w1']!.map((group) => group.activeTabId)).toEqual(selection)
  expect(saved.terminalLayoutsByTabId[tabId!]!.root).toEqual({ type: 'leaf', leafId })
  expect(saved.terminalLayoutsByTabId[tabId!]!.ptyIdsByLeafId).toEqual({
    [leafId!]: launched.ptyId
  })
  const restored = loadWorkspaceLayoutWithoutReport(
    'local',
    JSON.parse(JSON.stringify(saved)),
    nameBasedLoadContext()
  )
  expect(restored.layout.workspaces['folder:w1']!.tabs.map((tab) => tab.entityId)).toEqual([
    'existing-bot-tab',
    tabId
  ])
  expect(restored.layout.workspaces['folder:w1']!.leaves?.[leafId!]?.ptyId).toBe(launched.ptyId)
  expect(fixture.launches[0]!.background).toBe(true)
})
