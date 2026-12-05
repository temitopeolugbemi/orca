// New bot's "Home opens as": its Home Chat, or its agent's terminal once its first setup is done.
import { useState } from 'react'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostHas } from '@/lib/bot-host-status'
import type { Bot, BotHomeMode } from '../../../../shared/bot-types'
import { BOTS_HOME_MODE_RUNTIME_CAPABILITY } from '../../../../shared/bot-runtime-capabilities'
import { botCliHomePermission } from '../../../../shared/bots/bot-cli-home'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { botAgentLabel } from './bot-presentation'

/** Chat until Terminal is picked, which alone goes to bots.create; `offered` is false on the paths
 *  whose create never carries it (a shared link's, a bot card's), and an older host can't save it. */
export function useNewBotHomeMode(
  offered: boolean,
  setup: Pick<Bot, 'agent' | 'permissionMode'>,
  hostId: ExecutionHostId
) {
  const hostSaves = useBotHostHas(hostId, BOTS_HOME_MODE_RUNTIME_CAPABILITY)
  const [mode, setMode] = useState<BotHomeMode>('ui')
  const terminal = botCliHomePermission(setup) !== null
  const shown = terminal ? mode : 'ui'
  const asked = offered && hostSaves
  const sent = asked && shown === 'cli'
  return {
    params: sent ? { homeMode: shown } : {},
    dirty: sent,
    reset: (): void => setMode('ui'),
    field: asked ? (
      <NewBotHomeModeField
        value={shown}
        terminal={terminal}
        agent={setup.agent}
        onChange={setMode}
      />
    ) : null
  }
}

function NewBotHomeModeField({
  value,
  terminal,
  agent,
  onChange
}: {
  value: BotHomeMode
  terminal: boolean
  agent: Bot['agent']
  onChange: (mode: BotHomeMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('bots.new.homeMode', 'Home opens as')
  const values = { agent: botAgentLabel(agent) }
  return (
    <div className="min-w-0 space-y-1">
      <Label variant="settings">{label}</Label>
      <ToggleGroup
        role="radiogroup"
        aria-label={label}
        type="single"
        spacing={1}
        size="sm"
        variant="segmented-card"
        value={value}
        onValueChange={(next) => {
          if (next === 'ui' || next === 'cli') {
            onChange(next)
          }
        }}
      >
        <ToggleGroupItem role="radio" aria-checked={value === 'ui'} value="ui">
          {t('bots.new.homeModeChat', 'Chat')}
        </ToggleGroupItem>
        <ToggleGroupItem
          role="radio"
          aria-checked={value === 'cli'}
          value="cli"
          disabled={!terminal}
        >
          {t('bots.new.homeModeTerminal', 'Terminal')}
        </ToggleGroupItem>
      </ToggleGroup>
      <p className="text-2xs text-muted-foreground">
        {terminal
          ? t(
              'bots.new.homeModeHint',
              'With Terminal, opening the bot on this desktop shows {{agent}} in a terminal in its folder, once its first setup in Chat is done. It runs as you, not as the bot. Messages, runs and results still arrive in its Home Chat.',
              values
            )
          : t(
              'bots.new.homeModeUnavailable',
              'Orca can’t hold {{agent}}’s terminal to this bot’s permission, so its Home opens as Chat.',
              values
            )}
      </p>
    </div>
  )
}
