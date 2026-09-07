import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { getMarkdownTheme } from '@earendil-works/pi-coding-agent'
import { Markdown } from '@earendil-works/pi-tui'
import { createReviewCommand } from './createReviewCommand'
import type { ReviewOutput } from './output/reviewOutputSchema'
import { createModelRuntimeFromModelRegistry } from './createModelRuntimeFromModelRegistry'
import { cancelReview } from './cancelReview'
import { createPiDeps } from './createPiDeps'
import { createReviewEvents } from './state/createReviewEvents'
import { createReviewIdGenerator } from './state/createReviewIdGenerator'
import { createReviewSessionStore } from './state/createReviewSessionStore'
import { createReviewUi } from './ui/createReviewUi'

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const defaultDeps = {
  createModelRuntimeFromModelRegistry,
  createReviewCommand,
  createReviewEvents,
}

export function registerReviewCommand(pi: ExtensionAPI, deps = defaultDeps) {
  const { events } = deps.createReviewEvents()
  const { store } = createReviewSessionStore({ events })
  const { generateReviewId } = createReviewIdGenerator()

  let reviewLaunchesEnabled = true
  let session:
    | {
        abortController: AbortController
        ui: ReturnType<typeof createReviewUi>['ui']
        reviewCommand: ReturnType<typeof createReviewCommand>['reviewCommand']
      }
    | undefined

  pi.registerMessageRenderer<ReviewOutput>(
    'review',
    (message, _options, _theme) => {
      const content =
        typeof message.content === 'string' ? message.content : '(review)'
      return new Markdown(content, 0, 0, getMarkdownTheme())
    }
  )

  pi.on('session_start', (_event, ctx) => {
    reviewLaunchesEnabled = true
    session?.abortController.abort()
    session?.ui.unsubscribe()
    const piDeps = createPiDeps({ pi, ctx }, deps)
    const { ui } = createReviewUi({ ...piDeps, events, store })
    session = {
      abortController: new AbortController(),
      ui,
      reviewCommand: deps.createReviewCommand({
        ...piDeps,
        events,
        ui,
        generateReviewId,
      }).reviewCommand,
    }
  })

  pi.registerCommand('review', {
    description: 'Run a code review',
    handler: async (args, ctx) => {
      if (!reviewLaunchesEnabled) return
      if (!session) throw new Error('Review UI is not initialised')
      try {
        await session.reviewCommand({
          args,
          cwd: ctx.cwd,
          currentModelId: ctx.model && `${ctx.model.provider}/${ctx.model.id}`,
          availableModelIds: ctx.modelRegistry
            .getAvailable()
            .map((m) => `${m.provider}/${m.id}`),
          mode: ctx.mode === 'tui' ? 'tui' : 'print',
          signal: session.abortController.signal,
        })
      } catch (error) {
        ctx.ui.notify(`Review failed: ${messageFromError(error)}`, 'error')
      }
    },
  })

  pi.registerCommand('review-cancel', {
    description: 'Cancel a running code review',
    handler: async (_args, ctx) => {
      await cancelReview({
        reviews: store.list(),
        select: (title, options) => ctx.ui.select(title, options),
        cancel: (id) => store.cancel(id),
        notify: (message, level) => ctx.ui.notify(message, level),
      })
    },
  })

  pi.on('session_shutdown', async (_event, ctx) => {
    reviewLaunchesEnabled = false
    session?.abortController.abort()
    session?.ui.unsubscribe()
    session = undefined
    await store.abortAll()
    // ponytail: store stays subscribed across session replacement; session_start
    // fires again on the same registration and reviews must keep tracking.
    ctx.ui.setStatus('review', undefined)
  })
}

registerReviewCommand.defaultDeps = defaultDeps
