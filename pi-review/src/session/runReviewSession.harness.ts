import { SessionManager } from '@earendil-works/pi-coding-agent'
import { fromPartial } from '@total-typescript/shoehorn'
import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { withDeps } from 'foundation/testing/harness/withDeps'
import { fakeReviewOutput } from '../output/reviewOutput.fakes'
import { setupRunClaudeReviewSession } from './runClaudeReviewSession.harness'
import { runReviewSession } from './runReviewSession'

type CreateAgentSessionResult = Awaited<
  ReturnType<typeof runReviewSession.defaultDeps.createAgentSession>
>
type SessionListener = Parameters<
  CreateAgentSessionResult['session']['subscribe']
>[0]
type SessionEvent = Parameters<SessionListener>[0]

export const setupRunReviewSession = configureHarnesses(
  {
    inferTypesFrom: { defaultDeps: runReviewSession.defaultDeps },
  },
  setupRunClaudeReviewSession,
  async (userDeps) => {
    const deps = configureDependencies(
      {
        inferTypesFrom: { defaultDeps: runReviewSession.defaultDeps },
        userDeps,
      },
      {
        createSessionManager: (cwd) => SessionManager.inMemory(cwd),
        createAgentSession: async (options) => {
          const listeners = new Set<SessionListener>()
          const sessionManager =
            options?.sessionManager ?? SessionManager.inMemory(options?.cwd)
          return fromPartial<CreateAgentSessionResult>({
            session: {
              sessionManager,
              subscribe: (listener: SessionListener) => {
                listeners.add(listener)
                return () => {
                  listeners.delete(listener)
                }
              },
              prompt: async () => {
                for (const listener of listeners) {
                  listener(
                    fromPartial<SessionEvent>({
                      type: 'tool_execution_end',
                      toolName: 'finish-review',
                      result: { details: fakeReviewOutput() },
                      isError: false,
                    })
                  )
                }
              },
              abort: async () => {},
              dispose: () => {},
            },
          })
        },
      }
    )

    return {
      ...deps,
      runReviewSession: withDeps(runReviewSession, deps),
    }
  }
)
