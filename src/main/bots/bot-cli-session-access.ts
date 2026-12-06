import { InvalidArgumentError, type RpcContext } from '../runtime/rpc/core'
import { isAgentRpcCaller } from '../runtime/rpc/callers/rpc-caller-identity'
import { getActiveRpcAgentSessionId } from '../runtime/rpc/callers/active-call'

export function assertBotCliSessionOwner(context: RpcContext): void {
  if (context.orchestrationCaller || getActiveRpcAgentSessionId()) {
    throw new InvalidArgumentError(
      'Bot sessions cannot launch or inspect bot CLI sessions. Use the owner’s Orca app.'
    )
  }
  if (context.callerScope?.kind === 'bot-share') {
    throw new InvalidArgumentError('Teammates cannot launch or inspect bot CLI sessions.')
  }
  if (isAgentRpcCaller(context.caller)) {
    throw new InvalidArgumentError(
      'Agent callers cannot launch or inspect bot CLI sessions. Use the owner’s Orca app.'
    )
  }
  if (
    !context.caller ||
    (context.callerScope && context.callerScope.kind !== 'owner') ||
    context.plugin
  ) {
    throw new InvalidArgumentError('Bot CLI sessions require the owner’s Orca app.')
  }
}
