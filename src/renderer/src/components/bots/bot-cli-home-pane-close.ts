import type { TerminalPaneBindingController } from '../terminal-pane/layout/ownership/use-terminal-pane-layout-bindings'
import type { TerminalTabCloseIntent } from '../terminal/tab-lifecycle/terminal-tab-close-intent'
import { closeTerminalTab } from '../terminal/tab-lifecycle/terminal-tab-actions'
import { guardBotCliHomeClose } from './bot-cli-home-close-guard'

export type TerminalPaneCloseBindings = Pick<
  TerminalPaneBindingController,
  | 'clearSessionRestoredBannerForPane'
  | 'managerRef'
  | 'onCloseTab'
  | 'paneTransportsRef'
  | 'pendingCloseConfirmation'
  | 'setPendingCloseConfirmation'
  | 'setTerminalErrorsByPaneId'
  | 'syncPanePtyLayoutBinding'
  | 'syncPanePtyLayoutBindingForLeaf'
  | 'tabId'
  | 'updateSettings'
  | 'worktreeId'
>

export function guardBotCliHomePaneClose(
  { managerRef, worktreeId, tabId }: TerminalPaneCloseBindings,
  paneId: number,
  execute: (paneId: number, reason: TerminalTabCloseIntent, closeLastPane?: () => void) => void,
  resume: (paneId: number, checkedSessionId?: string) => void,
  checkedSessionId?: string
): boolean {
  const manager = managerRef.current
  const leafId = manager?.getLeafId(paneId)
  return (
    !!leafId &&
    guardBotCliHomeClose(
      { worktreeId, tabId, leafId },
      ({ sessionId, confirmed }) => {
        if (managerRef.current !== manager || manager?.getLeafId(paneId) !== leafId) {
          return
        }
        if (confirmed) {
          execute(paneId, 'user', () =>
            closeTerminalTab(tabId, {
              reason: 'user',
              checkedBotCliHome: sessionId,
              force: true,
              skipRunningProcessConfirm: true
            })
          )
        } else {
          resume(paneId, sessionId)
        }
      },
      undefined,
      checkedSessionId
    )
  )
}
