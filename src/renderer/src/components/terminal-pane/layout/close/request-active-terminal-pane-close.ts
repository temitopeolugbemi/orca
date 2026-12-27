import {
  REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT,
  type RequestActiveTerminalPaneCloseDetail
} from '@/constants/terminal'
import { useEffect, type RefObject } from 'react'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'

export function useActiveTerminalPaneCloseRequest(
  tabId: string,
  managerRef: RefObject<PaneManager | null>,
  onClose: (paneId: number) => void
): void {
  useEffect(
    () =>
      onActiveTerminalPaneCloseRequest(tabId, () => {
        const manager = managerRef.current
        const pane = manager?.getActivePane() ?? manager?.getPanes()[0]
        if (pane) {
          onClose(pane.id)
        }
      }),
    [tabId, managerRef, onClose]
  )
}

/** Asks the mounted pane of `tabId` to close its active split, with the usual running-process confirmation. */
export function requestActiveTerminalPaneClose(tabId: string): void {
  window.dispatchEvent(
    new CustomEvent<RequestActiveTerminalPaneCloseDetail>(
      REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT,
      { detail: { tabId } }
    )
  )
}

/** The mounted pane's side of `requestActiveTerminalPaneClose`. Returns the unsubscribe. */
export function onActiveTerminalPaneCloseRequest(
  tabId: string,
  closeActivePane: () => void
): () => void {
  const onRequest = (event: Event): void => {
    if (event instanceof CustomEvent && isCloseRequestFor(event.detail, tabId)) {
      closeActivePane()
    }
  }
  window.addEventListener(REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT, onRequest)
  return () => window.removeEventListener(REQUEST_ACTIVE_TERMINAL_PANE_CLOSE_EVENT, onRequest)
}

function isCloseRequestFor(detail: unknown, tabId: string): boolean {
  return (
    typeof detail === 'object' && detail !== null && 'tabId' in detail && detail.tabId === tabId
  )
}
