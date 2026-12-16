import { getCorrectnessInstructionsContent } from './config/defaults'
import { loadConfig } from './config/loadConfig'
import { formatReviewForContext } from './output/formatReviewForContext'
import type { ReviewOutput } from './output/reviewOutputSchema'
import type { createPiDeps } from './createPiDeps'
import type { createReviewEvents } from './state/createReviewEvents'
import type { createReviewIdGenerator } from './state/createReviewIdGenerator'
import type { createReviewUi } from './ui/createReviewUi'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { runReviewSession } from './session/runReviewSession'
import { acquireReviewSnapshot } from './git/acquireReviewSnapshot'
import { collectReviewParams } from './setup/collectReviewParams'
import { isAbortError } from './isAbortError'
import {
  renderTargetPrompt,
  type ReviewTarget,
} from './setup/renderTargetPrompt'
import { resolveTarget } from './setup/resolveTarget'
import { selectReviewModel } from './setup/selectReviewModel'

const defaultDeps = {
  acquireReviewSnapshot,
  collectReviewParams,
  loadConfig,
  resolveTarget,
  runReviewSession,
}

type ReviewCommandRuntimeDeps = Pick<
  ReturnType<typeof createPiDeps>,
  'notify' | 'sendMessage' | 'createModelRuntime'
> &
  ReturnType<typeof createReviewEvents> &
  Pick<ReturnType<typeof createReviewUi>, 'ui'> &
  ReturnType<typeof createReviewIdGenerator>

type ReviewCommandParams = {
  args: string
  cwd: string
  currentModelId: string | undefined
  availableModelIds: string[]
  mode: 'tui' | 'print'
  signal?: AbortSignal
}

function describeReviewTarget(reviewTarget: ReviewTarget): string {
  switch (reviewTarget.type) {
    case 'uncommitted':
      return 'Uncommitted changes'
    case 'baseBranch':
      return `Changes against ${reviewTarget.baseBranch}`
    case 'commit':
      return reviewTarget.title ?? `Commit ${reviewTarget.sha}`
    case 'freeform':
      return reviewTarget.instructions
  }
}

function mapReviewPaths(params: {
  output: ReviewOutput
  snapshotCwd: string
  sourceCwd: string
}): ReviewOutput {
  return {
    ...params.output,
    findings: params.output.findings.map((finding) => {
      const absoluteFilePath = finding.code_location.absolute_file_path
      const pathFromSnapshot = relative(params.snapshotCwd, absoluteFilePath)
      const isInsideSnapshot =
        pathFromSnapshot !== '' &&
        pathFromSnapshot !== '..' &&
        !pathFromSnapshot.startsWith(`..${sep}`) &&
        !isAbsolute(pathFromSnapshot)
      return {
        ...finding,
        code_location: {
          ...finding.code_location,
          absolute_file_path: isInsideSnapshot
            ? resolve(params.sourceCwd, pathFromSnapshot)
            : absoluteFilePath,
        },
      }
    }),
  }
}

export function createReviewCommand(
  runtimeDeps: ReviewCommandRuntimeDeps,
  deps = defaultDeps
) {
  async function reviewCommand(params: ReviewCommandParams): Promise<void> {
    const { config, configError, warnings } = await deps.loadConfig()
    if (params.signal?.aborted) {
      return
    }
    for (const warning of warnings) {
      runtimeDeps.notify(warning, 'warning')
    }
    if (configError) {
      runtimeDeps.notify(
        `Using default review config due to errors:\n${configError}`,
        'warning'
      )
    }

    const modelConfig =
      typeof config.model === 'string'
        ? { chooseFrom: [config.model] }
        : config.model

    const reviewParams = await deps.collectReviewParams({
      args: params.args,
      cwd: params.cwd,
      hasUI: params.mode === 'tui',
      currentModelId: params.currentModelId,
      availableModelIds: params.availableModelIds,
      modelConfig,
      reviewInstructionsGlob: config.reviewInstructionsGlob,
      notify: runtimeDeps.notify,
      runWithCancellableLoader: runtimeDeps.ui.runWithCancellableLoader,
      showReviewForm: runtimeDeps.ui.showReviewForm,
    })
    if (reviewParams === 'cancelled' || params.signal?.aborted) {
      return
    }

    const modelId =
      reviewParams.modelId ??
      selectReviewModel({
        modelConfig,
        currentModelId: params.currentModelId,
        availableModelIds: params.availableModelIds,
      })
    const selectedInstructions =
      reviewParams.reviewInstructions?.content ??
      (await getCorrectnessInstructionsContent())
    const instructionsLabel =
      reviewParams.reviewInstructions?.path ?? 'Correctness'
    runtimeDeps.notify(
      `Using review instructions: ${instructionsLabel}`,
      'info'
    )

    const prepare = async (signal: AbortSignal | undefined) => {
      const reviewTarget = await deps.resolveTarget({
        target: reviewParams.target,
        cwd: params.cwd,
      })
      const snapshot = await deps.acquireReviewSnapshot({
        cwd: params.cwd,
        signal,
      })
      return { reviewTarget, snapshot }
    }

    let prepared: Awaited<ReturnType<typeof prepare>>
    try {
      prepared =
        params.mode === 'tui'
          ? await runtimeDeps.ui.runWithCancellableLoader({
              description: 'Preparing review...',
              run: ({ signal }) =>
                prepare(
                  params.signal
                    ? AbortSignal.any([params.signal, signal])
                    : signal
                ),
            })
          : await prepare(params.signal)
    } catch (error) {
      if (isAbortError(error)) return
      throw error
    }

    const { reviewTarget, snapshot } = prepared
    if (params.signal?.aborted) {
      await snapshot[Symbol.asyncDispose]()
      return
    }
    const id = runtimeDeps.generateReviewId()
    const controller = new AbortController()
    runtimeDeps.events.publish({
      type: 'started',
      id,
      description: `${describeReviewTarget(reviewTarget)} · ${modelId}`,
      controller,
    })

    const runOwnedReview = async (): Promise<
      | { type: 'completed'; output: ReviewOutput }
      | { type: 'cancelled' }
      | { type: 'failed'; error: unknown }
    > => {
      try {
        await using _reviewSnapshot = snapshot
        const sessionResult = await deps.runReviewSession({
          config,
          cwd: snapshot.cwd,
          modelId,
          createModelRuntime: runtimeDeps.createModelRuntime,
          taskPrompt: `${renderTargetPrompt(reviewTarget)}\n\n${selectedInstructions}`,
          includeAgentsMd: reviewParams.includeAgentsMd ?? false,
          signal: controller.signal,
        })
        if ('cancelled' in sessionResult) return { type: 'cancelled' }
        if ('error' in sessionResult) {
          return { type: 'failed', error: sessionResult.error }
        }
        return {
          type: 'completed',
          output: mapReviewPaths({
            output: sessionResult.output,
            snapshotCwd: snapshot.cwd,
            sourceCwd: params.cwd,
          }),
        }
      } catch (error) {
        return { type: 'failed', error }
      }
    }

    const execute = async (): Promise<void> => {
      const terminal = await runOwnedReview()
      switch (terminal.type) {
        case 'cancelled':
          runtimeDeps.events.publish({ type: 'cancelled', id })
          return
        case 'failed':
          if (controller.signal.aborted) {
            runtimeDeps.events.publish({ type: 'cancelled', id })
            return
          }
          runtimeDeps.events.publish({
            type: 'failed',
            id,
            error: terminal.error,
          })
          return
        case 'completed':
          // Cancellation during snapshot lease disposal is ignored as disposal
          // is expected to be fast enough and delivering a finished review is desirable.
          try {
            runtimeDeps.sendMessage({
              customType: 'review',
              content: formatReviewForContext({
                output: terminal.output,
                cwd: params.cwd,
                modelId,
              }),
              display: true,
              details: { ...terminal.output, modelId },
            })
          } catch (error) {
            runtimeDeps.events.publish({ type: 'failed', id, error })
            return
          }
          runtimeDeps.events.publish({
            type: 'completed',
            id,
            output: terminal.output,
            modelId,
          })
      }
    }

    if (params.mode === 'tui') {
      // pi awaits command handlers before processing the next prompt, so
      // resolve after preparation and run only the reviewer in the background.
      // execute() never rejects: failures publish terminal events instead.
      void execute()
      return
    } else {
      // in non-tui mode, unless we await for the detached pi session to finish
      // pi will exit with no answer being generated
      await execute()
    }
  }

  return { reviewCommand }
}

createReviewCommand.defaultDeps = defaultDeps
