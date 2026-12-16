import { faker } from '@faker-js/faker'
import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { setupLoadConfig } from './config/loadConfig.harness'
import { createReviewCommand } from './createReviewCommand'
import { setupRunReviewSession } from './session/runReviewSession.harness'
import { setupCollectReviewParams } from './setup/collectReviewParams.harness'
import { setupResolveTarget } from './setup/resolveTarget.harness'

export const setupCreateReviewCommand = configureHarnesses(
  {
    inferTypesFrom: { defaultDeps: createReviewCommand.defaultDeps },
  },
  setupLoadConfig,
  setupCollectReviewParams,
  setupResolveTarget,
  setupRunReviewSession,
  async (userDeps) => {
    const deps = configureDependencies(
      {
        inferTypesFrom: { defaultDeps: createReviewCommand.defaultDeps },
        userDeps,
      },
      {
        acquireReviewSnapshot: async () => ({
          cwd: faker.system.directoryPath(),
          async [Symbol.asyncDispose]() {},
        }),
      }
    )
    return {
      ...deps,
      createReviewCommand: withDeps(createReviewCommand, deps),
    }
  }
)
