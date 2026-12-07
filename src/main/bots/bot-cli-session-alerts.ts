import type { OwnerNotice } from '../runtime/push/notifications/runtime-mobile-notification-controller'

export const BOT_CLI_HELD_DELIVERY_ALERT_MS = 10 * 60_000
export const BOT_CLI_UNRECOGNISED_SCREEN_ALERT_MS = 60_000
export const BOT_CLI_PERMISSION_QUESTION_ALERT_MS = 5 * 60_000
const BOT_CLI_SCREEN_CHECK_MS = 1_000

type AlertKind = 'held-delivery' | 'unrecognised-screen' | 'permission-question'
type Condition = { since: number; id?: string }
export type BotCliAlertSnapshot = {
  terminal: string
  botName: string
  worktreeId?: string
  paneKey?: string
  composer: boolean
  version?: string
  dialog: string | null | undefined
  approvals: readonly { key: string; openedAt: number }[] | undefined
  deliveryPending: boolean
}
type Watch = {
  timer?: ReturnType<typeof setTimeout>
  releaseExit?: () => void
  composer?: Condition
  delivery?: Condition
  questions: Map<string, Condition>
  hookDialog?: string
  version?: string
}

export class BotCliSessionAlerts {
  private readonly watches = new Map<string, Watch>()
  private sequence = 0

  constructor(
    private readonly deps: {
      read: (ptyId: string) => BotCliAlertSnapshot | null
      prepare: (ptyId: string) => Promise<void>
      onExit: (ptyId: string, stop: () => void) => () => void
      notify: (notice: OwnerNotice, kind: AlertKind, ptyId: string) => void
      dismiss: (id: string) => void
    }
  ) {}

  watch(ptyId: string): void {
    if (this.watches.has(ptyId) || !this.deps.read(ptyId)) {
      return
    }
    const watch: Watch = { composer: { since: Date.now() }, questions: new Map() }
    this.watches.set(ptyId, watch)
    watch.releaseExit = this.deps.onExit(ptyId, () => this.stop(ptyId))
    this.sample(ptyId, watch)
    this.arm(ptyId, watch)
  }

  turn(ptyId: string, working: boolean): void {
    this.watch(ptyId)
    const watch = this.watches.get(ptyId)
    if (!watch) {
      return
    }
    if (working) {
      if (!watch.composer?.id) {
        watch.composer = undefined
      }
    } else {
      watch.composer ??= { since: Date.now() }
    }
  }

  holdDelivery(ptyId: string): void {
    this.watch(ptyId)
    const watch = this.watches.get(ptyId)
    if (watch && this.deps.read(ptyId)?.deliveryPending) {
      watch.delivery ??= { since: Date.now() }
    }
  }

  deliveryFinished(ptyId: string): void {
    const watch = this.watches.get(ptyId)
    if (watch) {
      this.clear(watch.delivery)
      watch.delivery = undefined
    }
  }

  status(ptyId: string): AlertKind[] {
    const watch = this.watches.get(ptyId)
    return [
      ...(watch?.delivery?.id ? ['held-delivery' as const] : []),
      ...(watch?.composer?.id ? ['unrecognised-screen' as const] : []),
      ...(watch && [...watch.questions.values()].some((question) => question.id)
        ? ['permission-question' as const]
        : [])
    ]
  }

  stop(ptyId: string): void {
    const watch = this.watches.get(ptyId)
    if (!watch) {
      return
    }
    clearTimeout(watch.timer)
    watch.releaseExit?.()
    this.clear(watch.composer)
    this.clear(watch.delivery)
    for (const question of watch.questions.values()) {
      this.clear(question)
    }
    this.watches.delete(ptyId)
  }

  dispose(): void {
    for (const ptyId of this.watches.keys()) {
      this.stop(ptyId)
    }
  }

  private arm(ptyId: string, watch: Watch): void {
    if (this.watches.get(ptyId) !== watch) {
      return
    }
    watch.timer = setTimeout(() => {
      void this.deps
        .prepare(ptyId)
        .then(() => {
          if (this.watches.get(ptyId) === watch) {
            this.sample(ptyId, watch)
          }
        })
        .catch((error: unknown) => {
          console.warn('[bots] Could not check CLI session alerts:', error)
        })
        .finally(() => this.arm(ptyId, watch))
    }, BOT_CLI_SCREEN_CHECK_MS)
    watch.timer.unref?.()
  }

  private sample(ptyId: string, watch: Watch): void {
    const snapshot = this.deps.read(ptyId)
    if (!snapshot) {
      this.stop(ptyId)
      return
    }
    watch.version = snapshot.version ?? watch.version
    if (snapshot.composer) {
      this.clear(watch.composer)
      watch.composer = undefined
    }
    if (!snapshot.deliveryPending) {
      this.deliveryFinished(ptyId)
    }
    this.alert(
      ptyId,
      snapshot,
      'held-delivery',
      watch.delivery,
      BOT_CLI_HELD_DELIVERY_ALERT_MS,
      'Mail delivery is held',
      'Orca has held this bot’s message delivery for 10 minutes.'
    )
    this.alert(
      ptyId,
      snapshot,
      'unrecognised-screen',
      watch.composer,
      BOT_CLI_UNRECOGNISED_SCREEN_ALERT_MS,
      'Claude screen not recognised',
      `Orca can’t recognise this bot’s idle Claude screen${watch.version ? ` (Claude ${watch.version})` : ''}.`
    )
    this.sampleQuestions(ptyId, snapshot, watch)
  }

  private sampleQuestions(ptyId: string, snapshot: BotCliAlertSnapshot, watch: Watch): void {
    const current = new Map<string, number>(
      snapshot.approvals
        ? snapshot.approvals.map(({ key, openedAt }) => [key, openedAt])
        : [...watch.questions]
            .filter(([key]) => !key.startsWith('dialog:'))
            .map(([key, question]) => [key, question.since])
    )
    if (current.size) {
      const screenQuestion = snapshot.dialog && watch.questions.get(`dialog:${snapshot.dialog}`)
      if (screenQuestion) {
        const firstKey = current.keys().next().value!
        watch.questions.set(firstKey, screenQuestion)
        watch.questions.delete(`dialog:${snapshot.dialog}`)
      }
      watch.hookDialog = snapshot.dialog ?? watch.hookDialog
    } else if (snapshot.dialog) {
      if (snapshot.dialog === watch.hookDialog) {
        for (const [key, question] of watch.questions) {
          current.set(key, question.since)
        }
      } else {
        current.set(`dialog:${snapshot.dialog}`, Date.now())
      }
    } else if (snapshot.dialog === undefined) {
      // An unreadable frame cannot prove that a screen-only question was answered.
      for (const [key, question] of watch.questions) {
        if (key.startsWith('dialog:')) {
          current.set(key, question.since)
        }
      }
    } else {
      watch.hookDialog = undefined
    }
    for (const [key, question] of watch.questions) {
      if (!current.has(key)) {
        this.clear(question)
        watch.questions.delete(key)
      }
    }
    for (const [key, since] of current) {
      const question = watch.questions.get(key) ?? { since }
      watch.questions.set(key, question)
      this.alert(
        ptyId,
        snapshot,
        'permission-question',
        question,
        BOT_CLI_PERMISSION_QUESTION_ALERT_MS,
        'Claude is waiting for you',
        'This bot has had a permission question or dialog open for 5 minutes.'
      )
    }
  }

  private clear(condition: Condition | undefined): void {
    if (condition?.id) {
      this.deps.dismiss(condition.id)
    }
  }

  private alert(
    ptyId: string,
    snapshot: BotCliAlertSnapshot,
    kind: AlertKind,
    condition: Condition | undefined,
    threshold: number,
    title: string,
    body: string
  ): void {
    if (!condition || condition.id || Date.now() - condition.since < threshold) {
      return
    }
    condition.id = `bot-cli:${ptyId}:${kind}:${++this.sequence}`
    this.deps.notify(
      {
        id: condition.id,
        dismissible: true,
        title: `${snapshot.botName}: ${title}`,
        body: `${body} Open it with: orca terminal switch --terminal ${snapshot.terminal}`,
        worktreeId: snapshot.worktreeId,
        paneKey: snapshot.paneKey
      },
      kind,
      ptyId
    )
  }
}
