import { expect, it } from 'vitest'
import { setupPiHarness } from './pi.harness'

it('runs an interactive command with snapshots and keys', async () => {
  await using harness = await setupPiHarness()

  harness.pi.registerCommand('focus', {
    description: 'focus session timer',
    handler: async (_args, ctx) => {
      await ctx.ui.custom<null>((_tui, _theme, _keybindings, done) => {
        let running = false
        return {
          render: () => [`focus session: ${running ? 'running' : 'paused'}`],
          invalidate: () => {},
          handleInput: (data: string) => {
            if (data === ' ') running = !running
            if (data === 'q') done(null)
          },
          dispose: () => {},
        }
      })
    },
  })

  const {
    runCommand,
    withOperationInBackground,
    waitForTextToAppear,
    pressKey,
  } = harness

  const snapshots = await withOperationInBackground({
    operation: () => runCommand({ name: 'focus' }),
    interaction: async () => {
      const paused = await waitForTextToAppear({
        text: 'focus session: paused',
      })
      pressKey(' ')
      const running = await waitForTextToAppear({
        text: 'focus session: running',
      })
      pressKey(' ')
      const restored = await waitForTextToAppear({
        text: 'focus session: paused',
      })
      pressKey('q')
      return [paused, running, restored]
    },
  })

  expect(snapshots).toEqual([
    'focus session: paused',
    'focus session: running',
    'focus session: paused',
  ])
})

it('times out when the interaction does not close the component', async () => {
  await using harness = await setupPiHarness()
  harness.pi.registerCommand('demo', {
    description: 'demo command',
    handler: async (_args, ctx) => {
      await ctx.ui.custom<null>(() => ({
        render: () => ['stays open'],
        invalidate: () => {},
        dispose: () => {},
      }))
    },
  })

  await expect(
    harness.withOperationInBackground({
      operation: () => harness.runCommand({ name: 'demo' }),
      interaction: () => harness.waitForTextToAppear({ text: 'stays open' }),
      timeoutMs: 2,
    })
  ).rejects.toThrow('Operation timed out after 2ms.')
})
