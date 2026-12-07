import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export function botSessionRecord(
  sessionId: string,
  host: Pick<StructuredAgentSessionHost, 'deps'> | null = getStructuredAgentSessionHost()
) {
  const store = host?.deps?.store
  return typeof store?.getRecord === 'function' ? store.getRecord(sessionId) : undefined
}
