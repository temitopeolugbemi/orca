import type { IncomingMessage, ServerResponse } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import {
  BOT_CLI_MCP_SERVER,
  BOT_CLI_READ_TOOL,
  type BotCliToolCaller
} from '../../shared/bots/bot-cli-mailbox-tool'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { readBotCliMessage } from './bot-cli-mailbox-read'
import { readBody, RelayRefusal } from './tool-relay/bot-tool-relay-requests'

const ReadMessageArgs = z.strictObject({ messageId: z.string().min(1).max(256) })

export function botCliMailboxServer(
  runtime: OrcaRuntimeService,
  caller: () => BotCliToolCaller | null,
  signal?: AbortSignal
): Server {
  const server = new Server(
    { name: BOT_CLI_MCP_SERVER, version: '1' },
    { capabilities: { tools: {} } }
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: BOT_CLI_READ_TOOL,
        description:
          'Read one message addressed to this bot CLI session and record its check once.',
        inputSchema: {
          type: 'object',
          properties: { messageId: { type: 'string', minLength: 1, maxLength: 256 } },
          required: ['messageId'],
          additionalProperties: false
        }
      }
    ]
  }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      if (request.params.name !== BOT_CLI_READ_TOOL) {
        throw new Error('Unknown bot CLI tool')
      }
      const { messageId } = ReadMessageArgs.parse(request.params.arguments)
      const result = await readBotCliMessage(
        runtime,
        caller,
        messageId,
        signal ? AbortSignal.any([signal, extra.signal]) : extra.signal
      )
      return { content: [{ type: 'text', text: JSON.stringify(result) }] }
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : 'Read refused' }]
      }
    }
  })
  return server
}

export async function serveBotCliMailbox(
  req: IncomingMessage,
  res: ServerResponse,
  runtime: OrcaRuntimeService,
  caller: () => BotCliToolCaller | null,
  signal: AbortSignal
): Promise<void> {
  if (!caller()) {
    throw new RelayRefusal(403, 'Bot CLI session identity required.')
  }
  if (req.method !== 'POST') {
    throw new RelayRefusal(405, 'Method not allowed.')
  }
  const body = await readBody(req)
  signal.throwIfAborted()
  const server = botCliMailboxServer(runtime, caller, signal)
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  })
  const closed = new Promise<void>((resolve) => res.once('close', resolve))
  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, JSON.parse(body.toString('utf8')))
    await closed
  } finally {
    await server.close()
  }
}
