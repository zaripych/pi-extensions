import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { setupGitCommands } from '../git/commands.harness'
import { loadReviewFormData } from './loadReviewFormData'

export const setupLoadReviewFormData = configureHarnesses(
  {
    inferTypesFrom: { defaultDeps: loadReviewFormData.defaultDeps },
  },
  setupGitCommands,
  async (deps) => {
    const fullDeps = {
      ...deps,
      findReviewInstructions: deps.findReviewInstructions ?? (async () => []),
    }
    return {
      ...fullDeps,
      loadReviewFormData: withDeps(loadReviewFormData, fullDeps),
    }
  }
)
