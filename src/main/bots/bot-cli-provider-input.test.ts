// @orca-isolated-worker -- This suite owns the session store and recording PTY provider.
import { afterEach, beforeEach, expect, it } from 'vitest'
import { botCliInputFixture, PTY_ID } from './bot-cli-input.test-fixture'
import { claudeInputScreen, MCP_SCREEN } from './bot-cli-input-screen.test-fixture'
import { writePtyFromRuntimeController } from '../ipc/pty/runtime/operations'

let fixture: Awaited<ReturnType<typeof botCliInputFixture>>
beforeEach(async () => {
  fixture = await botCliInputFixture()
})
afterEach(async () => {
  await fixture?.close()
})

it('requires a caught-up provider composer after reattachment before agent input', async () => {
  const runtime = fixture.runtime
  const send = () =>
    fixture.asCaller({ kind: 'local-cli' }, () =>
      writePtyFromRuntimeController(fixture.deps, PTY_ID, 'fixture', 'driving')
    )
  runtime['providerSnapshotPreferredPtys'].add(PTY_ID)
  expect(send).toThrow('idle Claude composer')
  const adopt = (data: string) =>
    runtime['adoptProviderVisibleSnapshot'](PTY_ID, runtime['getPtyLifecycleGeneration'](PTY_ID), {
      data,
      cols: 240,
      rows: 40,
      seq: runtime.getPtyOutputSequence(PTY_ID),
      source: 'headless',
      alternateScreen: false,
      visibleProjection: { lines: ['Fixture screen'] }
    })
  await adopt('')
  expect(send).toThrow('idle Claude composer')
  await adopt(MCP_SCREEN.join('\r\n'))
  expect(send).toThrow('idle Claude composer')
  await adopt(claudeInputScreen())
  expect(send).not.toThrow()
  fixture.paint(MCP_SCREEN.join('\r\n'))
  expect(send).toThrow('idle Claude composer')
  expect(fixture.write.mock.calls).toEqual([[PTY_ID, 'fixture']])
})
