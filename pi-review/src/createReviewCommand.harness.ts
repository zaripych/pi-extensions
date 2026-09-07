import { faker } from '@faker-js/faker'
import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { setupLoadConfig } from './config/loadConfig.harness'
import { fakeReviewOutput } from './output/reviewOutput.fakes'
import { createReviewCommand } from './createReviewCommand'
import { setupCollectReviewParams } from './setup/collectReviewParams.harness'
import { setupResolveTarget } from './setup/resolveTarget.harness'

export const setupCreateReviewCommand = configureHarnesses(
  {
    inferTypesFrom: { defaultDeps: createReviewCommand.defaultDeps },
  },
  setupLoadConfig,
  setupCollectReviewParams,
  setupResolveTarget,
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
        runReviewSession: async () => ({ output: fakeReviewOutput() }),
      }
    )
    return {
      ...deps,
      createReviewCommand: withDeps(createReviewCommand, deps),
    }
  }
)
