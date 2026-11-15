import { EventEmitter, once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { configureHarnesses } from '../configureHarnesses'
import { setupMockObservation } from '../observation/setupMockObservation'

/**
 * Emulates the register-review-command pattern: a command renders a
 * component, waits for a key, and either starts the review session or
 * cancels. The harness exposes a domain wait built on waitForMock.
 */
const setupReviewSessionCommand = configureHarnesses(
  setupMockObservation,
  (userDeps) => {
    const keys = new EventEmitter()
    let screen: string[] = []
    const render = userDeps.observeMock(vi.fn((): string[] => screen))
    const runReviewSession = userDeps.observeMock(
      vi.fn(async (_params: { modelId: string }) => 'session started')
    )
    const runCommand = userDeps.observeMock(
      vi.fn(async (): Promise<string> => {
        screen = ['Ctrl+Enter to submit, Esc to cancel']
        render()
        const [key] = await once(keys, 'press')
        if (key === 'escape') return 'cancelled'
        return runReviewSession({ modelId: 'selected' })
      })
    )
    return {
      runCommand,
      runReviewSession,
      render,
      waitForTextToAppear: (params: { text: string }) =>
        userDeps.waitForMock({
          mock: render,
          result: ({ result }) =>
            result.find((line: string) => line.includes(params.text)),
        }),
      pressKey: (key: string) => {
        keys.emit('press', key)
      },
    }
  }
)

it('does not start a review session when the user cancels setup', async () => {
  await using harness = await setupReviewSessionCommand()
  const {
    runCommand,
    runReviewSession,
    waitForTextToAppear,
    withOperationInBackground,
    pressKey,
  } = harness

  const result = await withOperationInBackground({
    operation: () => runCommand(),
    interaction: async () => {
      const line = await waitForTextToAppear({ text: 'Ctrl+Enter' })
      pressKey('escape')
      return line
    },
  })

  expect(result).toContain('Ctrl+Enter')
  expect(runReviewSession).not.toHaveBeenCalled()
})
