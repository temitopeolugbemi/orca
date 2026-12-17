import type { Bot } from '../../shared/bot-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'

export function botCliHomeProfile(bot: Bot, settings: GlobalSettings, repos: Repo[]) {
  return partialRuntimeStore({
    getRepos: () => repos,
    getBots: () => [bot],
    saveBot: (value) => Object.assign(bot, value),
    removeBot: () => false,
    getProjectGroups: () => [],
    createProjectGroup: () => {
      throw new Error('No group creation in this fixture')
    },
    getFolderWorkspaces: () => [],
    updateFolderWorkspace: () => {
      throw new Error('No folder write in this fixture')
    },
    flushPendingOrThrowAsync: async () => {},
    getSettings: () => ({ ...settings, botsEnabled: true })
  })
}
