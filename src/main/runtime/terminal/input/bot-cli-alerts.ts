import { OrcaRuntimeWithTitlelessPaneAgentIdentity } from '../wait/titleless-pane-agent-identity'
import { BotCliSessionAlerts, type BotCliAlertSnapshot } from '../../../bots/bot-cli-session-alerts'
import {
  botCliSessionForPane,
  botCliSessionForPty,
  isBotCliPty
} from '../../../bots/bot-cli-session-input'
import { BotCliSessionApprovals } from '../../../bots/bot-cli-session-approvals'
import type { AgentHookEventPayload } from '../../../../shared/agent-hook-listener/listener-event'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { showsClaudeDialog } from '../wait/claude-open-dialog-hold'
import { observeBotCliTurn, forgetBotCliTurnInput } from '../../../bots/bot-cli-turn-input'

export abstract class OrcaRuntimeWithBotCliAlerts extends OrcaRuntimeWithTitlelessPaneAgentIdentity {
  readonly botCliApprovals = new BotCliSessionApprovals()
  private readonly botCliDeliveryMessages = new Map<string, Set<string>>()
  private readonly endedBotCliPtys = new Set<string>()
  protected abstract readBotCliComposerHold(ptyId: string): 'prompt' | null

  readonly botCliAlerts = new BotCliSessionAlerts({
    read: (ptyId) => this.readBotCliAlertSnapshot(ptyId),
    prepare: (ptyId) => this.catchUpTrustedScreen(ptyId),
    onExit: (ptyId, stop) =>
      this.subscribeToPtyExit(ptyId, () => {
        forgetBotCliTurnInput(ptyId)
        stop()
        this.botCliDeliveryMessages.delete(ptyId)
        this.endedBotCliPtys.delete(ptyId)
      }),
    notify: (notice, kind, ptyId) => {
      const record = botCliSessionForPty(ptyId)
      const bot = this.store?.getBots?.().find((entry) => entry.id === record?.cli?.botId)
      const enabled =
        kind === 'permission-question'
          ? bot?.notifications.needsPermission
          : bot?.notifications.couldNotFinish
      if (enabled === false || bot?.paused) {
        return
      }
      this.mobileNotifications.dispatchOwnerNotice(notice, this.store?.getSettings().notifications)
    },
    dismiss: (id) => this.mobileNotifications.dismiss(id)
  })

  observeBotCliHook(event: AgentHookEventPayload): void {
    observeBotCliTurn(event)
    this.botCliApprovals.observe(event)
    const record = botCliSessionForPane(event.paneKey)
    if (!record?.cli || event.payload.agentType !== 'claude' || event.isReplay) {
      return
    }
    const ptyId = record.cli.ptyId
    if (event.hookEventName === 'SessionEnd') {
      this.endedBotCliPtys.add(ptyId)
      this.botCliAlerts.stop(ptyId)
      this.botCliDeliveryMessages.delete(ptyId)
    } else {
      this.botCliAlerts.watch(ptyId)
      if (!event.toolAgentId) {
        if (event.hookEventName === 'UserPromptSubmit') {
          this.botCliAlerts.turn(ptyId, true)
        }
        if (event.hookEventName === 'Stop' || event.hookEventName === 'StopFailure') {
          this.botCliAlerts.turn(ptyId, false)
        }
      }
    }
  }

  observeBotCliPane(change: AgentPaneChange): void {
    const record = botCliSessionForPane(change.paneKey)
    if (!record?.cli || record.cli.endedAt !== null) {
      return
    }
    this.botCliAlerts.watch(record.cli.ptyId)
    const phase = change.kind === 'moved' ? change.to : change.phase
    if (phase === 'working' || change.kind !== 'observed') {
      this.botCliAlerts.turn(record.cli.ptyId, phase === 'working')
    }
  }

  observeBotCliPointer(ptyId: string, messageIds: readonly string[], held: boolean): void {
    if (!isBotCliPty(ptyId) || !messageIds.length) {
      return
    }
    if (this.readBotCliAlertSnapshot(ptyId)?.deliveryPending === false) {
      this.botCliAlerts.deliveryFinished(ptyId)
    }
    const messages = this.botCliDeliveryMessages.get(ptyId) ?? new Set<string>()
    for (const id of messageIds) {
      messages.add(id)
    }
    this.botCliDeliveryMessages.set(ptyId, messages)
    this.botCliAlerts.watch(ptyId)
    if (held) {
      this.botCliAlerts.holdDelivery(ptyId)
    }
  }

  botCliPaneHasOpenDialog(ptyId: string): boolean {
    const record = botCliSessionForPty(ptyId)
    if (!record?.cli) {
      return false
    }
    const { paneKey } = record.cli
    const screenLines = this.readCurrentTrustedScreen(ptyId)?.lines.filter((line) => line.trim())
    return (
      this.botCliApprovals.readOpenApprovals(paneKey).length > 0 ||
      (screenLines !== undefined &&
        (showsClaudeDialog(screenLines) ||
          screenLines.slice(-14).some((line) => /Space to select.*Esc to reject all/.test(line))))
    )
  }

  private readBotCliAlertSnapshot(ptyId: string): BotCliAlertSnapshot | null {
    const record = botCliSessionForPty(ptyId)
    if (
      !isBotCliPty(ptyId) ||
      this.endedBotCliPtys.has(ptyId) ||
      (record?.cli && record.cli.endedAt !== null) ||
      this.isPtyStopRequested(ptyId) ||
      this.getPtyLivenessVerdict(ptyId)?.status === 'exited'
    ) {
      this.botCliDeliveryMessages.delete(ptyId)
      return null
    }
    const terminal = record?.cli?.terminal ?? this.getExistingTerminalHandlesForPtyId(ptyId)[0]
    if (!terminal) {
      return null
    }
    const bot = this.store?.getBots?.().find((entry) => entry.id === record?.cli?.botId)
    const screen = this.readCurrentTrustedScreen(ptyId)
    const lines = screen?.lines.filter((line) => line.trim())
    const dialog =
      lines &&
      (showsClaudeDialog(lines) ||
        lines.slice(-14).some((line) => /Space to select.*Esc to reject all/.test(line)))
    const messages = this.botCliDeliveryMessages.get(ptyId)
    const db = this.getExistingOrchestrationDb()
    if (messages && db) {
      for (const id of messages) {
        const message = db.getMessageById(id)
        if (!message || message.read || (message.delivered_at && !message.pointer_enter_pending)) {
          messages.delete(id)
        }
      }
    }
    return {
      terminal,
      botName: bot?.name ?? record?.cli?.botId ?? 'Bot CLI',
      worktreeId: record?.location.workspaceId,
      paneKey: record?.cli?.paneKey,
      composer: this.readBotCliComposerHold(ptyId) === null,
      version: lines?.join('\n').match(/Claude Code v(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)/)?.[1],
      dialog: !lines?.length
        ? undefined
        : dialog
          ? lines
              .slice(-14)
              .map((line) =>
                line
                  .replace(/[❯✔]/g, '')
                  .replace(/\d+:\d{2}/g, '')
                  .trim()
              )
              .join('\n')
          : null,
      approvals: record?.cli
        ? this.botCliApprovals.readOpenApprovals(record.cli.paneKey)
        : undefined,
      deliveryPending: (messages?.size ?? 0) > 0
    }
  }
}
