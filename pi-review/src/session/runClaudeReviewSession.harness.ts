import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { fakeReviewOutput } from '../output/reviewOutput.fakes'
import { runClaudeReviewSession } from './runClaudeReviewSession'

export const setupRunClaudeReviewSession = configureHarnesses(
  {
    inferTypesFrom: { defaultDeps: runClaudeReviewSession.defaultDeps },
  },
  async (userDeps) => {
    const deps = configureDependencies(
      {
        inferTypesFrom: { defaultDeps: runClaudeReviewSession.defaultDeps },
        userDeps,
      },
      {
        runClaudeCli: async () => ({
          exitCode: 0,
          stdout: JSON.stringify({
            type: 'result',
            is_error: false,
            structured_output: fakeReviewOutput(),
          }),
          stderr: '',
        }),
      }
    )

    return {
      ...deps,
      runClaudeReviewSession: withDeps(runClaudeReviewSession, deps),
    }
  }
)
