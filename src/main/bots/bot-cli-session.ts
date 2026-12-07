import { randomUUID } from 'node:crypto'
import { botCliHomePermission } from '../../shared/bots/bot-cli-home'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { makePaneKey } from '../../shared/workspace-layout/stable-pane-id'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { InvalidArgumentError, type RpcContext } from '../runtime/rpc/core'
import { requireStructuredHostUnlessShuttingDown } from './bot-structured-host'
import { botWorkspaceSelector } from './bot-chat-session'
import { botHomeFolder } from './bot-home'
import { sessionMcpLaunchTools } from '../mcp-servers/session-mcp-launch'
import { botCliSessionCommand } from './bot-cli-session-command'
import { prepareBotCliSessionSpawn } from './bot-cli-session-spawn'
import { assertBotCliSessionOwner } from './bot-cli-session-access'
import { isNativeLocalLocation } from '../../shared/execution-host/execution-host'
import { requireBotCliToolDaemon } from './bot-cli-session-tools'
import { botToolRelay } from './tool-relay/bot-tool-relay'
import { takeProviderRelayFrontPin } from '../provider-relay/provider-relay-front-pins'
import { BOT_CLI_MAILBOX_PATH, BOT_CLI_MCP_SERVER } from '../../shared/bots/bot-cli-mailbox-tool'
import { prepareBotCliSessionInstructions } from './bot-cli-session-instructions'
import {
  reserveBotCliSessionLease,
  proveBotCliSessionLease,
  endBotCliSession
} from './bot-cli-session-lease'

export async function launchBotCliSession(context: RpcContext, botId: string) {
  assertBotCliSessionOwner(context)
  const { runtime } = context
  runtime.bots.assertEnabled()
  const bot = runtime.bots.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('The bot no longer exists.')
  }
  if (bot.agent !== 'claude') {
    throw new InvalidArgumentError('Bot CLI sessions currently support Claude only.')
  }
  if (bot.firstRun || bot.shareViewer !== undefined) {
    throw new InvalidArgumentError(
      'Finish this bot’s setup in its owner’s chat before starting a CLI session.'
    )
  }
  const permission = botCliHomePermission(bot)
  if (permission === null) {
    throw new InvalidArgumentError(
      'This bot’s permission setting cannot be used in a Claude CLI session.'
    )
  }
  const sessionId = randomUUID()
  const now = Date.now()
  const envelope = {
    sessionId,
    clientOperationId: mintAgentSessionOperationId(now),
    expectedRuntimeFence: null,
    payloadFingerprint: ''
  }
  const callerKey = `bot-cli:${bot.id}`
  const worktree = botWorkspaceSelector(bot)
  const resolved = await runtime.resolveStructuredAgentSessionCreateIntent({
    envelope,
    worktree,
    agent: 'claude',
    callerKey
  })
  const host = await requireStructuredHostUnlessShuttingDown(runtime)
  if (!isNativeLocalLocation(resolved.location)) {
    throw new InvalidArgumentError('Start this bot’s CLI session on its native host.')
  }
  const daemon = await requireBotCliToolDaemon()
  const tabId = randomUUID(),
    leafId = randomUUID()
  const cli = {
    daemonInstance: daemon.getDaemonIdentity()!.launchNonce,
    botId,
    ptyId: randomUUID(),
    terminal: runtime.createPreAllocatedTerminalHandle(),
    paneKey: makePaneKey(tabId, leafId),
    startedAt: now,
    endedAt: null
  }
  const { record } = await host.deps.store.founding.commit({
    sessionId,
    location: resolved.location,
    provider: 'claude',
    accountHome: resolved.accountHome,
    launchDirectory: botHomeFolder(bot),
    cli,
    options: { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permission },
    expectedFence: null,
    spawnToken: '',
    claimKeyId: host.deps.claimKeyId,
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'New CLI session' },
    hostTab: false,
    operation: {
      callerKey,
      operationId: envelope.clientOperationId,
      fingerprint: computeAgentSessionPayloadFingerprint({
        method: 'bots.cli.launch',
        sessionId,
        fields: { botId, cli }
      })
    },
    now
  })
  let dispatched = false
  let dispose = () => {}
  let spawnToken: string | undefined
  try {
    const instructions = await prepareBotCliSessionInstructions(runtime, bot, record)
    const reserved = await reserveBotCliSessionLease(host.deps.store, record, host.deps.claimKeyId)
    spawnToken = reserved.lease.reservedSpawnToken!
    let mailboxOrigin: string | undefined
    const { tools } = await sessionMcpLaunchTools(bot, record, botHomeFolder(bot), {
      relays: true,
      spawnToken,
      relay: {
        hostRevocationGeneration: (owner) => botToolRelay.hostRevocationGeneration(owner),
        grant: async (owner, folders, options) => {
          const grant = await botToolRelay.grant(owner, folders, {
            ...options,
            keepFor: {
              chatKey: sessionId,
              cwd: botHomeFolder(bot),
              spawnToken,
              pty: { client: daemon, ptyId: cli.ptyId }
            }
          })
          mailboxOrigin = grant.origin
          return grant
        }
      },
      isHostMcpEnabled: () =>
        runtime.bots.list().find((entry) => entry.id === botId)?.hostMcpServers === true
    })
    if (!mailboxOrigin) {
      throw new Error('The bot CLI mailbox has no tool relay.')
    }
    const mailboxUrl = `${mailboxOrigin}${BOT_CLI_MAILBOX_PATH}`
    dispose = prepareBotCliSessionSpawn(cli.paneKey, (launch) =>
      botCliSessionCommand(launch, permission, tools, {
        sessionId,
        spawnToken: reserved.lease.reservedSpawnToken!,
        mailboxUrl,
        ...instructions
      })
    )
    const terminal = await runtime.createTerminal(worktree, {
      startupAgent: 'claude',
      agentArgs: null,
      tabId,
      leafId,
      sessionId: cli.ptyId,
      preAllocatedHandle: cli.terminal,
      requireFreshPane: true,
      presentation: 'background',
      activate: false,
      focus: false,
      cwd: botHomeFolder(bot),
      sessionOptions: { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permission },
      isNewSession: true,
      onPtySpawnDispatched: () => {
        dispatched = true
      }
    })
    if (terminal.ptyId !== cli.ptyId || terminal.handle !== cli.terminal) {
      throw new Error('The bot CLI launch returned a different terminal identity.')
    }
    if (!terminal.processId) {
      throw new Error('The bot CLI terminal did not report its process identity.')
    }
    if (runtime.getPtyLivenessVerdict(cli.ptyId)?.status === 'exited') {
      throw new Error('The bot CLI terminal ended during launch.')
    }
    const live = await proveBotCliSessionLease(host.deps.store, reserved, terminal.processId)
    if (runtime.getPtyLivenessVerdict(cli.ptyId)?.status === 'exited') {
      throw new Error('The bot CLI terminal ended before its lease was ready.')
    }
    runtime.botCliAlerts.watch(cli.ptyId)
    return {
      sessionId,
      kind: 'cli' as const,
      ...cli,
      lease: live.lease.claimStatus,
      tools: {
        servers: [...tools.servers.map((server) => server.name), BOT_CLI_MCP_SERVER],
        appBound: tools.appBound
      }
    }
  } catch (error) {
    if (!dispatched || runtime.getPtyLivenessVerdict(cli.ptyId)?.status === 'exited') {
      await endBotCliSession(host.deps.store, host.deps.store.requireWritableRecord(sessionId), {
        outcome: dispatched ? 'exit-observed' : 'reservation-unused'
      })
    }
    throw error
  } finally {
    dispose()
    takeProviderRelayFrontPin({ chatKey: sessionId, spawnToken })
  }
}
