import { useRef } from 'react'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { TerminalPaneCloseBindings } from './bot-cli-home-pane-close'
import { useTerminalPaneCloseActions } from '../terminal-pane/layout/close/use-terminal-pane-close-actions'
import { closeTerminalTab } from '../terminal/tab-lifecycle/terminal-tab-actions'
import TerminalPaneHeaderOverlay from '../terminal-pane/titles/TerminalPaneHeaderOverlay'
import TerminalContextMenu from '../terminal-pane/context-menu/TerminalContextMenu'
import PinnedTabCloseDialogSurface from '../terminal-pane/layout/close/PinnedTabCloseDialogSurface'
import { dispatchTerminalShortcutAction } from '../terminal-pane/input/keyboard/terminal-keyboard-action-dispatch'
import { resolveTerminalShortcutAction } from '../terminal-pane/input/keyboard/terminal-shortcut-policy'
import { WORKSPACE } from './bot-cli-home-tabs.test-fixture'

const noop = () => {}

export function pressCloseShortcut(
  bindings: TerminalPaneCloseBindings,
  onRequestClosePane: (id: number) => void
) {
  const event = new KeyboardEvent('keydown', {
    key: 'w',
    code: 'KeyW',
    metaKey: true,
    cancelable: true
  })
  const action = resolveTerminalShortcutAction(event, true)
  const manager = bindings.managerRef.current
  if (!action || !manager) {
    throw new Error('Mod+W did not resolve a pane action')
  }
  dispatchTerminalShortcutAction(action, event, manager, {
    tabId: bindings.tabId,
    worktreeId: WORKSPACE,
    fallbackCwd: '/fixture/bot',
    expandedPaneIdRef: { current: null },
    setExpandedPane: noop,
    restoreExpandedLayout: noop,
    refreshPaneSizes: noop,
    persistLayoutSnapshot: noop,
    toggleExpandPane: noop,
    setSearchOpen: noop,
    focusSearchInput: noop,
    searchOpenRef: { current: false },
    onRequestClosePane,
    onClearPaneScrollback: noop,
    onSetTitle: noop,
    onClearPaneTitle: noop,
    paneTransportsRef: bindings.paneTransportsRef,
    paneCwdRef: { current: new Map() },
    managerRef: bindings.managerRef,
    getKeyboardSplitTelemetrySource: () => 'keyboard',
    armNativeOnlyShortcut: noop
  })
}

export function closeBindings(manager: PaneManager, tabId: string): TerminalPaneCloseBindings {
  return {
    managerRef: { current: manager },
    tabId,
    worktreeId: WORKSPACE,
    paneTransportsRef: { current: new Map() },
    onCloseTab: (reason) => closeTerminalTab(tabId, { reason }),
    clearSessionRestoredBannerForPane: noop,
    pendingCloseConfirmation: null,
    setPendingCloseConfirmation: noop,
    setTerminalErrorsByPaneId: noop,
    syncPanePtyLayoutBinding: noop,
    syncPanePtyLayoutBindingForLeaf: noop,
    updateSettings: async () => {}
  }
}

export function ClosePaneSurface({
  bindings,
  menu = false
}: {
  bindings: TerminalPaneCloseBindings
  menu?: boolean
}) {
  const actions = useTerminalPaneCloseActions(bindings)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const manager = bindings.managerRef.current
  const panes = manager?.getPanes() ?? []
  const active = manager?.getActivePane()
  return (
    <>
      <TerminalPaneHeaderOverlay
        tabId={bindings.tabId}
        worktreeId={WORKSPACE}
        cwd="/fixture/bot"
        showAlwaysOnHeaders
        isTabPinned
        paneCount={panes.length}
        isSplit={panes.length > 1}
        activePaneId={active?.id}
        panes={panes}
        paneTitles={{}}
        sessionRestoredBannerPaneIds={new Map()}
        paneTitleOverlayRects={Object.fromEntries(
          panes.map((pane, index) => [pane.id, { left: index * 300, top: 0, width: 300 }])
        )}
        renamingPaneId={null}
        renameValue=""
        renameInputRef={renameInputRef}
        titleUsesLightSurface={false}
        paneTitleBackground="var(--background)"
        terminalContentVisible
        hiddenStartupStyle={{}}
        managerRef={bindings.managerRef}
        paneTransportsRef={bindings.paneTransportsRef}
        onSplitPane={noop}
        onBeginPaneDrag={noop}
        onActivatePaneTitleInteraction={noop}
        onPaneTitleContextMenu={noop}
        onStartRename={noop}
        onRemoveTitle={noop}
        onClosePane={actions.handleRequestClosePane}
        onRenameValueChange={noop}
        onRenameSubmit={noop}
        onRenameCancel={noop}
        onRenameBlur={noop}
      />
      <TerminalContextMenu
        open={menu}
        onOpenChange={noop}
        menuPoint={{ x: 20, y: 20 }}
        menuOpenedAtRef={{ current: 0 }}
        canClosePane
        closePaneLabel="Close Pane"
        canExpandPane={false}
        menuPaneIsExpanded={false}
        onCopy={noop}
        addToChat={null}
        onSelectAll={noop}
        onPaste={noop}
        onSplitRight={noop}
        onSplitDown={noop}
        keybindings={{}}
        canEqualizePaneSizes={false}
        onEqualizePaneSizes={noop}
        onClosePane={() => active && actions.handleRequestClosePane(active.id)}
        onClearScreen={noop}
        onResetTerminal={noop}
        canContinueAgentSessionInNewSession={false}
        onContinueAgentSessionInNewSession={noop}
        onForkAgentSession={noop}
        canToggleNativeChat={false}
        isNativeChatView={false}
        onToggleNativeChat={noop}
        canResumeInNewNativeChat={false}
        onResumeInNewNativeChat={noop}
        onCopyAgentSessionContext={noop}
        quickCommandHosts={[]}
        quickCommandHostLoadFailed={false}
        quickCommandHostOwnershipPending={false}
        quickCommandRepoLabel={null}
        onQuickCommand={noop}
        onAddQuickCommand={noop}
        onToggleExpand={noop}
        onSetTitle={noop}
        onClearPaneTitle={noop}
        canClearPaneTitle={false}
        onCopyTerminalId={noop}
        onCopyPaneId={noop}
        canCopyAgentSessionId={false}
        onCopyAgentSessionId={noop}
        onRestoreTerminalFocus={noop}
      />
      <PinnedTabCloseDialogSurface />
    </>
  )
}
