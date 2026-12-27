import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import type { BotHomeOpenOptions } from '@/lib/shared-bot-pending-open'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { openBotCliPane } from './bot-cli-pane-open'
import { botErrorMessage } from './bot-presentation'

export type BotCliSessionAddress = { sessionId: string; paneKey: string; live: boolean }

export async function openBotCliSession(
  bot: Bot,
  sessionId: string,
  options?: Pick<BotHomeOpenOptions, 'current' | 'rpc'>
): Promise<boolean> {
  try {
    const status = await callBotRpc<BotCliSessionAddress>(
      bot,
      'bots.cli.status',
      { sessionId },
      options?.rpc
    )
    if (options?.current?.() === false) {
      return false
    }
    if (!status.live) {
      toast.info(translate('bots.chats.cliEndedTip', 'This CLI session has ended.'))
      return false
    }
    await useAppStore.getState().fetchFolderWorkspaces({
      runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot))
    })
    if (options?.current?.() === false) {
      return false
    }
    const opened = openBotCliPane(bot, status.paneKey)
    if (!opened) {
      toast.error(translate('bots.chats.cliUnavailable', 'This CLI session could not be opened.'))
    }
    return opened
  } catch (error) {
    if (options?.rpc) {
      throw error
    }
    toast.error(botErrorMessage(error))
    return false
  }
}
