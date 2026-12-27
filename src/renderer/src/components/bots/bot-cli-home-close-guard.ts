import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { desktopBotHome, isLocalBotOwner } from './desktop-bot-home'
import { readDesktopHomeTabAddress } from './bot-home-tab-address'
import { botErrorMessage } from './bot-presentation'

type CloseTarget = { worktreeId: string; tabId: string; leafId?: string }
type HomeCloseCheck = { sessionId: string; confirmed: boolean }
const pending = new Set<string>()

/** Returns true while this Home close waits for its address or the owner's consent. */
export function guardBotCliHomeClose(
  target: CloseTarget,
  onClose: (check: HomeCloseCheck) => void,
  onCancel?: () => void,
  checkedSessionId?: string
): boolean {
  if (!readBotsEnabled()) {
    return false
  }
  const bot = readBots().find(
    (candidate) =>
      isLocalBotOwner(candidate) &&
      folderWorkspaceKey(candidate.folderWorkspaceId) === target.worktreeId
  )
  const home = bot ? desktopBotHome(bot) : null
  if (!bot || home?.kind !== 'cli' || checkedSessionId === home.sessionId) {
    return false
  }
  const state = useAppStore.getState()
  const unified = state.unifiedTabsByWorktree[target.worktreeId]?.find(
    (tab) => tab.contentType === 'terminal' && tab.entityId === target.tabId
  )
  if (unified?.executionHostId && unified.executionHostId !== 'local') {
    return false
  }
  const tab = state.tabsByWorktree[target.worktreeId]?.find((entry) => entry.id === target.tabId)
  const current = (): boolean => {
    const now = useAppStore
      .getState()
      .tabsByWorktree[target.worktreeId]?.find((entry) => entry.id === target.tabId)
    return (
      now !== undefined &&
      now.createdAt === tab?.createdAt &&
      (now.generation ?? 0) === (tab?.generation ?? 0)
    )
  }
  const matches = (paneKey: string): boolean => {
    const pane = parsePaneKey(paneKey)
    return (
      pane !== null &&
      pane.tabId === target.tabId &&
      (!target.leafId || target.leafId === pane.leafId)
    )
  }
  const address = readDesktopHomeTabAddress(bot, target.worktreeId)
  if (address?.paneKey && !matches(address.paneKey)) {
    return false
  }
  const key = `${bot.id}:${home.sessionId}:${target.tabId}:${target.leafId ?? ''}`
  if (pending.has(key)) {
    return true
  }
  pending.add(key)
  const cancel = (): void => {
    pending.delete(key)
    onCancel?.()
  }
  const close = (confirmed: boolean): void => {
    pending.delete(key)
    if (current()) {
      onClose({ sessionId: home.sessionId, confirmed })
    } else {
      onCancel?.()
    }
  }
  const ask = (): void => {
    if (!current()) {
      cancel()
      return
    }
    useAppStore.getState().requestPinnedTabCloseConfirm({
      tabLabel: bot.name,
      botCliHome: true,
      onConfirm: () => close(true),
      onCancel: cancel
    })
  }
  if (address?.paneKey) {
    ask()
  } else {
    void callBotRpc<{ sessionId: string; paneKey: string; live: boolean }>(bot, 'bots.cli.status', {
      botId: bot.id,
      sessionId: home.sessionId
    })
      .then((status) => {
        if (status.sessionId !== home.sessionId || !parsePaneKey(status.paneKey)) {
          throw new Error(
            translate('bots.closeCliHome.unavailable', 'Could not verify this CLI Home. Try again.')
          )
        }
        if (status.live && matches(status.paneKey)) {
          ask()
        } else {
          close(false)
        }
      })
      .catch((error: unknown) => {
        cancel()
        toast.error(botErrorMessage(error))
      })
  }
  return true
}
