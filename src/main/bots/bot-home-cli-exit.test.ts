// @orca-isolated-worker -- Real bot CLI launch and hook HTTP ingress.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { buildBody, postHookEvent } from '../agent-hooks/server/testing/server.test-fixtures'
import { botCliSessionFixture } from './bot-cli-session.test-fixture'
import { launchBotCliSession } from './bot-cli-session'
import { forgetBotCliTurnInput } from './bot-cli-turn-input'
import { PTY_ID } from './bot-cli-input.test-fixture'

vi.mock('../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

let fixture: Awaited<ReturnType<typeof botCliSessionFixture>>
let server: AgentHookServer
beforeEach(async () => {
  forgetBotCliTurnInput(PTY_ID)
  fixture = await botCliSessionFixture()
  server = new AgentHookServer()
  await server.start({ env: 'production', userDataPath: join(fixture.root, 'hook-server') })
  server.setClaudePermissionHolds(fixture.runtime.terminalWorkerApprovals)
})
afterEach(async () => {
  server?.stop()
  vi.restoreAllMocks()
  await fixture?.close()
})

it('ends a launched bot CLI session through the existing Claude exit marker', async () => {
  const launched = await launchBotCliSession(fixture.context, fixture.bot.id)
  vi.spyOn(fixture.runtime, 'readLaunchedAgentForeground').mockResolvedValue('shell')
  const post = async (payload: Record<string, unknown>) => {
    const response = await postHookEvent(
      server,
      buildBody(
        { session_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', cwd: fixture.root, ...payload },
        {
          paneKey: launched.paneKey,
          tabId: launched.paneKey.split(':')[0],
          worktreeId: 'folder:w1',
          agentProcess: JSON.stringify({
            pid: 4242,
            platform: 'darwin',
            startTime: 'fixture-start'
          })
        }
      )
    )
    expect(response.status).toBe(204)
  }
  await post({ hook_event_name: 'UserPromptSubmit', prompt: 'Inspect this bot CLI session' })
  await post({ hook_event_name: 'SessionEnd', reason: 'prompt_input_exit' })
  await vi.waitFor(() =>
    expect(fixture.store.getRecord(launched.sessionId)).toMatchObject({
      cli: { endedAt: expect.any(Number) },
      lease: { claimStatus: 'released' }
    })
  )
})
