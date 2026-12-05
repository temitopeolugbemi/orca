// A bot's general settings, one subpage each: its agent and model, its permissions, its Home.
import { Check, House } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmBotAgentSwitch } from '@/components/bots/bot-home-chat-confirm'
import { useBotAgentMenu } from '@/components/bots/use-bot-agent-choices'
import { BotAgentLaunchPicker, type BotAgentSetup } from '@/components/bots/BotAgentLaunchPicker'
import { botAgentLabel, botErrorMessage } from '@/components/bots/bot-presentation'
import type { BotSettingsPage } from '@/components/bots/settings-view/bot-settings-place'
import {
  NATIVE_CHAT_PERMISSION_MODE_ICONS,
  nativeChatPermissionModeDescription,
  nativeChatPermissionModeLabel
} from '@/components/native-chat/session/options/controls/native-chat-permission-mode-labels'
import {
  SettingsInsetGroup,
  SettingsInsetRow
} from '@/components/bots/settings-view/BotSettingsRows'
import { useTranslate } from '@/i18n/use-translate'
import { openBotChat } from '@/lib/bot-catalog'
import { useBotHostHas } from '@/lib/bot-host-status'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  agentChatPermissionModes,
  chatAsksNoApprovals,
  savedChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { botHomeMode, type Bot, type BotHomeMode } from '../../../../../shared/bot-types'
import { BOTS_HOME_MODE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { botCliHomePermission } from '../../../../../shared/bots/bot-cli-home'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useBotSettingsModel } from './use-bot-settings-model'

type Update = (updates: BotUpdateParams['updates']) => Promise<Bot | null>

type ChoiceRow = Omit<React.ComponentProps<typeof SettingsInsetRow>, 'end' | 'onOpen'>

/** One choice of a settings radio group: its row, marked at the end while picked. */
function SettingsChoiceRow({
  on,
  row,
  disabled,
  onSelect
}: {
  on: boolean
  row: ChoiceRow
  disabled?: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      data-row-icon={row.icon ? '' : undefined}
      disabled={disabled}
      onClick={onSelect}
      className="block w-full text-left outline-none transition-colors hover:bg-accent/60 focus-visible:bg-accent/60 disabled:pointer-events-none"
    >
      <SettingsInsetRow
        {...row}
        wrapDetail
        end={on ? <Check aria-hidden className="size-4 text-foreground" /> : null}
      />
    </button>
  )
}

/** Agent and model: the picker, under its label at any width; switching agents asks first. */
export function BotAgentSettings({ bot, update }: { bot: Bot; update: Update }): React.JSX.Element {
  const t = useTranslate()
  const menu = useBotAgentMenu(bot.hostId, true, bot.agent)
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const defaultModelHint = useBotSettingsModel(bot, worktreeId)
  const confirmAgentSwitch = useConfirmBotAgentSwitch()
  // The permission has its own subpage; the picker sets the agent and what it runs on.
  const setAgentSetup = async ({ agent, launch }: BotAgentSetup): Promise<void> => {
    if (agent === bot.agent) {
      if (JSON.stringify(launch) !== JSON.stringify(bot.launch)) {
        await update({ launch: launch ?? null })
      }
      return
    }
    if (
      !(await confirmAgentSwitch(bot, agent)) ||
      !(await update({ agent, launch: launch ?? null }))
    ) {
      return
    }
    // The Home Chat starts fresh now, not on its next message, so its tab already runs the new agent.
    await openBotChat(bot).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  return (
    <SettingsInsetGroup>
      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="min-w-0 text-[13px]">
          <div className="font-medium leading-[18px]">{t('settings.bots.agent', 'Agent')}</div>
          <p className="text-xs leading-4 text-muted-foreground">
            {t(
              'settings.bots.agentModelDescription',
              'Used for bot conversations and automations. A new model applies to new conversations; the Home Chat keeps its current one.'
            )}
          </p>
        </div>
        <BotAgentLaunchPicker
          model={menu.model}
          choices={menu.choices}
          value={{ agent: bot.agent, launch: bot.launch, permissionMode: bot.permissionMode }}
          worktreeId={worktreeId}
          defaultModelHint={defaultModelHint}
          withPermission={false}
          onChange={(setup) => void setAgentSetup(setup)}
        />
      </div>
    </SettingsInsetGroup>
  )
}

/** The bot's starting permission for new sessions; "Same as chats" follows the chat setting. */
export function BotPermissionSettings({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const support = agentChatPermissionModes(bot.agent)
  const asksNoApprovals = chatAsksNoApprovals(bot.agent)
  const saved =
    support && bot.permissionMode
      ? savedChatPermissionMode(support, bot.permissionMode)
      : bot.permissionMode
  // An agent that asks no approvals only ever runs with full access.
  const current: AgentChatPermissionMode | null = asksNoApprovals ? 'full-access' : (saved ?? null)
  const modes: readonly AgentChatPermissionMode[] = asksNoApprovals
    ? ['full-access']
    : (support?.modes ?? AGENT_CHAT_PERMISSION_MODES)
  const choice = (
    key: string,
    on: boolean,
    row: ChoiceRow,
    select: () => void
  ): React.JSX.Element => (
    <SettingsChoiceRow key={key} on={on} row={row} disabled={asksNoApprovals} onSelect={select} />
  )
  return (
    <div role="radiogroup" aria-label={t('settings.bots.permissions', 'Permissions')}>
      <SettingsInsetGroup
        foot={
          asksNoApprovals
            ? undefined
            : t(
                'settings.bots.permissionsDescription',
                'The starting permission for new sessions. Anything beyond it asks in the session.',
                { name: bot.name }
              )
        }
      >
        {asksNoApprovals
          ? null
          : choice(
              'inherit',
              current === null,
              {
                title: t('settings.bots.permissionSameAsChats', 'Same as chats'),
                detail: t(
                  'settings.bots.permissionSameAsChatsDescription',
                  'Starts like any new chat, from your chat permission setting.'
                )
              },
              () => void update({ permissionMode: null })
            )}
        {modes.map((mode) => {
          const Icon = NATIVE_CHAT_PERMISSION_MODE_ICONS[mode]
          return choice(
            mode,
            current === mode,
            {
              icon: <Icon />,
              title: nativeChatPermissionModeLabel(mode, t),
              detail: nativeChatPermissionModeDescription(mode, bot.agent, t)
            },
            () => void update({ permissionMode: mode })
          )
        })}
      </SettingsInsetGroup>
    </div>
  )
}

/** The root's "Home opens as" row, for the owner alone (a teammate's copy never opens a terminal),
 *  where the bot's host saves it. */
export function BotHomeModeRow({
  bot,
  open
}: {
  bot: Bot
  open: (page: BotSettingsPage) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostSaves = useBotHostHas(bot.hostId, BOTS_HOME_MODE_RUNTIME_CAPABILITY)
  if (bot.shareViewer || !hostSaves) {
    return null
  }
  return (
    <SettingsInsetRow
      icon={<House />}
      title={t('settings.bots.homeMode.title', 'Home opens as')}
      // Terminal only while its terminal can take the bot's permission; otherwise Chat opens.
      value={
        botHomeMode(bot) === 'cli' && botCliHomePermission(bot) !== null
          ? t('settings.bots.homeMode.terminal', 'Terminal')
          : t('settings.bots.homeMode.chat', 'Chat')
      }
      page="home-mode"
      onOpen={() => open('home-mode')}
    />
  )
}

/** What opening the bot on a desktop shows: its page, or its agent's terminal in its folder. */
export function BotHomeModeSettings({
  bot,
  update
}: {
  bot: Bot
  update: Update
}): React.JSX.Element {
  const t = useTranslate()
  const mode = botHomeMode(bot)
  const terminal = botCliHomePermission(bot) !== null
  const shown = terminal ? mode : 'ui'
  const values = { name: bot.name, agent: botAgentLabel(bot.agent) }
  // Only on a change and alone: no other update carries it, so an older host still takes those.
  const pick = (next: BotHomeMode): void => {
    if (next !== mode) {
      void update({ homeMode: next })
    }
  }
  return (
    <div role="radiogroup" aria-label={t('settings.bots.homeMode.title', 'Home opens as')}>
      <SettingsInsetGroup
        foot={t(
          'settings.bots.homeMode.description',
          'Either way, messages, runs and results still arrive in {{name}}’s Home Chat.',
          values
        )}
      >
        <SettingsChoiceRow
          on={shown === 'ui'}
          row={{ title: t('settings.bots.homeMode.chat', 'Chat') }}
          onSelect={() => pick('ui')}
        />
        <SettingsChoiceRow
          on={shown === 'cli'}
          disabled={!terminal}
          row={{
            title: t('settings.bots.homeMode.terminal', 'Terminal'),
            muted: !terminal,
            detail: !terminal
              ? t(
                  'settings.bots.homeMode.terminalUnavailable',
                  'Orca can’t hold {{agent}}’s terminal to {{name}}’s permission, so its Home opens as Chat.',
                  values
                )
              : bot.firstRun
                ? t(
                    'settings.bots.homeMode.terminalAfterSetup',
                    'After its first setup in Chat, opening {{name}} on this desktop shows {{agent}} in a terminal in its folder. It runs as you, not as {{name}}.',
                    values
                  )
                : t(
                    'settings.bots.homeMode.terminalDescription',
                    'Opening {{name}} on this desktop shows {{agent}} in a terminal in its folder. It runs as you, not as {{name}}.',
                    values
                  )
          }}
          onSelect={() => pick('cli')}
        />
      </SettingsInsetGroup>
    </div>
  )
}
