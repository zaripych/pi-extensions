import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { setupPiHarness } from 'shared/testing/pi.harness'
import {
  fakeModel,
  fakeModelRuntime,
  fakeSessionShutdownEvent,
  fakeSessionStartEvent,
} from 'shared/testing/pi/fakes'
import { setupCreateReviewCommand } from './createReviewCommand.harness'
import { setupCreateReviewEvents } from './state/createReviewEvents.harness'
import { registerReviewCommand } from './register'

export const setupRegisterReviewCommand = configureHarnesses(
  {
    inferTypesFrom: {
      defaultDeps: registerReviewCommand.defaultDeps,
      harnesses: [setupPiHarness],
    },
  },
  async (userDeps) =>
    configureDependencies(
      { userDeps },
      {
        createModelRuntimeFromModelRegistry: () => async () => ({
          model: fakeModel(),
          modelRuntime: fakeModelRuntime(),
        }),
        // setupLoadConfig and first-render initTheme() perform real local disk I/O,
        // which exceeds setupMockObservation's 5 ms in-process default under parallel load.
        operationTimeoutMs: () => 250,
        waitForMocksTimeoutMs: () => 250,
      }
    ),
  setupPiHarness,
  setupCreateReviewCommand,
  setupCreateReviewEvents,
  async (userDeps) => {
    // register's createReviewEvents dep hands it the events instance the
    // composed harness already created, so the harness and register share one.
    const deps = configureDependencies(
      {
        inferTypesFrom: { defaultDeps: registerReviewCommand.defaultDeps },
        userDeps,
      },
      {
        createReviewEvents: () => ({ events: userDeps.events }),
      }
    )
    withDeps(registerReviewCommand, deps)(userDeps.pi)
    // pi emits session_start right after the extension registers and before
    // any command can run.
    await userDeps.sessionStart(fakeSessionStartEvent())
    const waitForReviewToFinish = () =>
      userDeps.waitForMock({
        mock: userDeps.events.publish,
        call: ({ args: [event] }) =>
          (event.type === 'completed' ||
            event.type === 'failed' ||
            event.type === 'cancelled') &&
          event,
      })
    return {
      ...userDeps,
      ...deps,
      waitForReviewToFinish,
      // Settles any review still running when the test ends.
      [Symbol.asyncDispose]: async () => {
        await userDeps.sessionShutdown(fakeSessionShutdownEvent())
      },
    }
  }
)
