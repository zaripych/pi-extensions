import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { setupSpawnToFile } from './spawnToFile.harness'
import { setupTmpDir } from '../../testing/setupTmpDir'
import { acquireReviewSnapshot } from './acquireReviewSnapshot'

export const setupAcquireReviewSnapshot = configureHarnesses(
  {
    inferTypesFrom: { defaultDeps: acquireReviewSnapshot.defaultDeps },
  },
  setupSpawnToFile,
  setupTmpDir,
  async (userDeps) => {
    const deps = configureDependencies(
      {
        inferTypesFrom: { defaultDeps: acquireReviewSnapshot.defaultDeps },
        userDeps,
      },
      { cp: acquireReviewSnapshot.defaultDeps.cp }
    )

    return {
      ...deps,
      acquireReviewSnapshot: withDeps(acquireReviewSnapshot, deps),
    }
  }
)
