import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import { openCodeCollapsesPaste } from '../../../../shared/agent-launch/startup/agent-prompt-injection'

export type HeldAgentPrompt = {
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  /** Synchronous writability recheck run after the last await, immediately before retry Enter. */
  assertWritable?: () => void
  prompt: string | undefined
  heldBudgetMs: number
}

/** Whether an OpenCode send keeps retrying past its resolution: OpenCode inserts a paste it
 *  collapses into `[Pasted ~N lines]` asynchronously, so an Enter that beats it leaves the prompt
 *  unsent (#45760). */
export function armsOpenCodePasteRetry(held: HeldAgentPrompt): boolean {
  return (
    // Why: a busy OpenCode steers or queues the send with no new turn edge to end the wait on.
    held.baseline.status !== 'working' &&
    held.prompt !== undefined &&
    openCodeCollapsesPaste(held.prompt)
  )
}
