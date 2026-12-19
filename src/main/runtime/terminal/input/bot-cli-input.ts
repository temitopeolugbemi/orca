import { setTimeout as delay } from 'node:timers/promises'
import { OrcaRuntimeWithBotCliAlerts } from './bot-cli-alerts'
import {
  botCliSessionForPty,
  isBotCliPty,
  assertBotCliPtyMutation,
  BotCliInputRefusedError
} from '../../../bots/bot-cli-session-input'
import { getActiveRpcCaller } from '../../rpc/callers/active-call'
import { isAgentRpcCaller } from '../../rpc/callers/rpc-caller-identity'
import {
  selectLatestAgentStatusRow,
  selectFreshExplicitAgentStatusRow
} from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { mapExplicitAgentStateToRuntimeTerminalStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import {
  readRecognizedAgentComposerDraftFromContext,
  type DeferredPointerComposerState
} from './agent-composer-draft-reader'
import { showsClaudeDialog } from '../wait/claude-open-dialog-hold'
import { findTerminalWaitBlockedSignal } from '../../agent-state-rules/blocked-text-layer'
import { CLAUDE_COMPOSER_PROMPT } from '../../../../shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import { COMPOSER_FRAME_LINE } from '../../../../shared/terminal/input/terminal-composer-draft'
import { readBotCliMailComposerText } from './bot-cli-mail-composer'
import { botHomeSession } from '../../../../shared/bots/bot-home-session'
import { botCliMailboxNotice } from '../../../../shared/bots/bot-cli-mailbox-tool'
import {
  AGENT_PROMPT_SUBMIT,
  isHeldAgentPromptDraft
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { MAILBOX_POINTER_WRITE_ATTEMPTED } from '../../orchestration/db/messages/mailbox-pointer-enter-state'

type BotCliInputPurpose = 'agent' | 'mail-text' | 'mail-enter'

export abstract class OrcaRuntimeWithBotCliInput extends OrcaRuntimeWithBotCliAlerts {
  protected abstract deliverPendingMessagesForPty(ptyId: string): void
  protected abstract armDeliveryRecheck(ptyId: string): void

  override registerPty(...args: Parameters<OrcaRuntimeWithBotCliAlerts['registerPty']>): void {
    super.registerPty(...args)
    if (args[3]?.reattach) {
      queueMicrotask(() => this.retryBotCliHomeMail(args[0]))
    }
  }

  retryBotCliHomeMail(ptyId: string): void {
    const session = botCliSessionForPty(ptyId)
    if (!session?.cli || session.cli.endedAt !== null || !this.ptysById.get(ptyId)?.connected) {
      return
    }
    const bot = this.store?.getBots?.().find((bot) => bot.id === session.cli!.botId)
    const home = bot && botHomeSession(bot)
    if (home?.kind === 'cli' && home.sessionId === session.sessionId) {
      this.restoreReattachedAgentStatus(ptyId)
      this.deliverPendingMessagesForPty(ptyId)
      this.armDeliveryRecheck(ptyId)
    }
  }

  readBotCliInputHold(ptyId: string, purpose: BotCliInputPurpose = 'agent'): 'prompt' | null {
    const record = botCliSessionForPty(ptyId)
    if (!record?.cli) {
      return isBotCliPty(ptyId) ? 'prompt' : null
    }
    if (
      this.botCliApprovals.hasOpenApproval(record.cli.paneKey) ||
      this.hasOpenApprovalForPty(ptyId)
    ) {
      return 'prompt'
    }
    const join = this.readHookRowJoinForPty(ptyId, record.cli.terminal)
    const row =
      join &&
      selectLatestAgentStatusRow({
        handles: new Set(join.handles),
        paneKey: record.cli.paneKey,
        hookRows: join.hookRows
      })
    const observedAt = row?.evidenceObservedAt ?? row?.receivedAt
    const now = Date.now()
    if (
      !row ||
      row.agentType !== 'claude' ||
      mapExplicitAgentStateToRuntimeTerminalStatus(row.state) !== 'idle' ||
      row.restoredUnconfirmed === true ||
      typeof row.receivedAt !== 'number' ||
      observedAt === undefined ||
      !Number.isFinite(observedAt) ||
      observedAt > now ||
      (now - observedAt <= AGENT_STATUS_STALE_AFTER_MS &&
        selectFreshExplicitAgentStatusRow(join!) !== row) ||
      observedAt <
        Math.max(record.cli.startedAt, this.agentPromptExplicitStatusFloorByPtyId.get(ptyId) ?? 0)
    ) {
      return 'prompt'
    }
    return this.readBotCliComposerHold(ptyId, true, purpose)
  }

  private readBotCliComposerDraft(ptyId: string, typedOnly: boolean): string | null {
    const screen = this.readCurrentTrustedScreen(ptyId)
    const context =
      this.readWholeScreenModel(ptyId)?.emulator.getCursorLineContext() ??
      this.readCurrentProviderVisibleState(ptyId)?.composerContext ??
      null
    const draft = typedOnly
      ? readBotCliMailComposerText(context)
      : readRecognizedAgentComposerDraftFromContext(context, 'claude', false)
    if (
      !screen ||
      !context ||
      !context.rows
        .findLast((line) => ['\u276f', '\u203a', '\u00bb'].includes(line.trimStart()[0]))
        ?.trimStart()
        .startsWith(CLAUDE_COMPOSER_PROMPT) ||
      !context.rowsBelow.some((line) => COMPOSER_FRAME_LINE.test(line.trim())) ||
      showsClaudeDialog(screen.lines) ||
      findTerminalWaitBlockedSignal(screen.lines.join('\n').toLowerCase(), { wholeText: true }) !==
        null ||
      draft === null
    ) {
      return null
    }
    return draft
  }

  protected readBotCliComposerHold(
    ptyId: string,
    requireEmpty = false,
    purpose: BotCliInputPurpose = 'agent'
  ): 'prompt' | null {
    const draft = this.readBotCliComposerDraft(ptyId, purpose !== 'agent')
    if (draft === null || (purpose === 'mail-enter' && !draft)) {
      return 'prompt'
    }
    if (requireEmpty && draft) {
      // Only Orca's staged pointer may receive Enter while the composer contains text.
      if (!this.isBotCliStagedPointer(ptyId, draft)) {
        return 'prompt'
      }
    }
    return null
  }

  private isBotCliStagedPointer(ptyId: string, draft: string): boolean {
    const cli = botCliSessionForPty(ptyId)?.cli
    const incarnation = cli && this.getTerminalProcessIncarnation(cli.terminal)
    const pending =
      cli && incarnation
        ? this.getExistingOrchestrationDb()
            ?.getPendingMailboxPointerMessages(cli.terminal)
            .filter(
              (message) =>
                message.pointer_pty_id === ptyId &&
                message.pointer_process_incarnation === incarnation &&
                (message.pointer_enter_pending ?? 0) >= MAILBOX_POINTER_WRITE_ATTEMPTED
            )
        : undefined
    return (
      !!pending?.length &&
      isHeldAgentPromptDraft(draft, botCliMailboxNotice(pending.map(({ id }) => id)), 0)
    )
  }

  protected verifyBotCliMailPointerInComposer(
    ptyId: string,
    pointer: string
  ): DeferredPointerComposerState {
    const draft = this.readBotCliComposerDraft(ptyId, true)
    if (draft === null) {
      return 'unreadable'
    }
    return isHeldAgentPromptDraft(draft, pointer, 0) && this.isBotCliStagedPointer(ptyId, draft)
      ? 'matched'
      : 'missing'
  }

  protected override providerScreenHasComposerDraft(ptyId: string): boolean {
    return isBotCliPty(ptyId)
      ? !!readBotCliMailComposerText(this.readCurrentProviderVisibleState(ptyId)?.composerContext)
      : super.providerScreenHasComposerDraft(ptyId)
  }

  protected writeBotCliMailEnter(ptyId: string): boolean {
    if (this.readBotCliInputHold(ptyId, 'mail-enter') !== null) {
      return false
    }
    this.invalidateBotCliMailProviderScreen(ptyId)
    return this.ptyController?.write(ptyId, AGENT_PROMPT_SUBMIT, 'orchestration') === true
  }

  assertBotCliInput(ptyId: string): void {
    assertBotCliPtyMutation(ptyId)
    if (isAgentRpcCaller(getActiveRpcCaller()) && this.readBotCliInputHold(ptyId)) {
      throw new BotCliInputRefusedError()
    }
  }

  protected async waitForBotCliInput(ptyId: string, isCurrent: () => boolean): Promise<void> {
    while (true) {
      if (!isCurrent() || this.isPtyStopRequested(ptyId)) {
        throw new Error('terminal_not_writable')
      }
      if (!this.readBotCliInputHold(ptyId, 'mail-text')) {
        return
      }
      this.botCliAlerts.holdDelivery(ptyId)
      await delay(1000, undefined, { signal: this.getPtyLifecycleSignal(ptyId) })
      await this.catchUpTrustedScreen(ptyId, true)
    }
  }
}
