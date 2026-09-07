import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { setupLoadReviewFormData } from './loadReviewFormData.harness'
import { collectReviewParams } from './collectReviewParams'

export const setupCollectReviewParams = configureHarnesses(
  {
    inferTypesFrom: { defaultDeps: collectReviewParams.defaultDeps },
  },
  setupLoadReviewFormData,
  async (deps) => ({
    ...deps,
    collectReviewParams: withDeps(collectReviewParams, deps),
  })
)
