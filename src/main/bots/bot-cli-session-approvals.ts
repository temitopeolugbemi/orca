import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'
import { botCliSessionForPane } from './bot-cli-session-input'

type BotCliApproval = {
  sessionId: string
  toolUseId: string | undefined
  helper: string | undefined
  openedAt: number
}

export class BotCliSessionApprovals {
  private readonly open = new Map<string, BotCliApproval[]>()

  observe(event: AgentHookEventPayload): void {
    const record = botCliSessionForPane(event.paneKey)
    if (!record || record.cli?.endedAt !== null || event.payload.agentType !== 'claude') {
      return
    }
    const current = (this.open.get(event.paneKey) ?? []).filter(
      (approval) => approval.sessionId === record.sessionId
    )
    if (event.hookEventName === 'PermissionRequest') {
      if (
        !current.some(
          (approval) =>
            approval.toolUseId === event.toolUseId && approval.helper === event.toolAgentId
        )
      ) {
        current.push({
          sessionId: record.sessionId,
          toolUseId: event.toolUseId,
          helper: event.toolAgentId,
          openedAt: Date.now()
        })
      }
      this.open.set(event.paneKey, current)
      return
    }
    if (event.isReplay) {
      return
    }
    const completedTool =
      event.hookEventName === 'PostToolUse' || event.hookEventName === 'PostToolUseFailure'
    const completedTurn = ['Stop', 'StopFailure', 'SubagentStop', 'UserPromptSubmit'].includes(
      event.hookEventName ?? ''
    )
    const remaining = current.filter((approval) => {
      if (event.hookEventName === 'SessionEnd') {
        return false
      }
      if (approval.helper !== event.toolAgentId) {
        return true
      }
      return !(
        completedTurn ||
        (completedTool && event.toolUseId && approval.toolUseId === event.toolUseId)
      )
    })
    if (remaining.length) {
      this.open.set(event.paneKey, remaining)
    } else {
      this.open.delete(event.paneKey)
    }
  }

  hasOpenApproval(paneKey: string): boolean {
    const record = botCliSessionForPane(paneKey)
    return (
      record?.cli?.endedAt === null &&
      this.open.get(paneKey)?.some((approval) => approval.sessionId === record.sessionId) === true
    )
  }

  readOpenApprovals(paneKey: string): { key: string; openedAt: number }[] {
    const record = botCliSessionForPane(paneKey)
    return record?.cli?.endedAt === null
      ? (this.open.get(paneKey) ?? [])
          .filter((approval) => approval.sessionId === record.sessionId)
          .map((approval) => ({
            key: JSON.stringify([approval.sessionId, approval.toolUseId, approval.helper]),
            openedAt: approval.openedAt
          }))
      : []
  }
}
