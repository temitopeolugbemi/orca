import { expect, it } from 'vitest'
import { makeTestBot } from './bot.test-fixture'
import { botHomeMode, normalizePersistedBots } from '../bot-types'

it('loads a saved bot whose homeMode is missing or malformed, and opens it on its chat Home', () => {
  const missing = JSON.parse(JSON.stringify(makeTestBot({ id: 'bot-old' })))
  delete missing.homeMode
  const malformed = {
    ...JSON.parse(JSON.stringify(makeTestBot({ id: 'bot-odd' }))),
    homeMode: 'tui'
  }

  const loaded = normalizePersistedBots([missing, malformed])

  expect(loaded.map((bot) => [bot.id, botHomeMode(bot)])).toEqual([
    ['bot-old', 'ui'],
    ['bot-odd', 'ui']
  ])
})
