import { BorderedLoader, DynamicBorder } from '@earendil-works/pi-coding-agent'
import { Container, Text } from '@earendil-works/pi-tui'
import type { ReviewFormData } from '../setup/loadReviewFormData'
import { ReviewForm, type ReviewFormResult } from './ReviewForm'
import { createOpenModelSelector } from './createOpenModelSelector'
import type { createPiDeps } from '../createPiDeps'
import type { ReviewEvents } from '../state/createReviewEvents'
import type { ReviewSessionStore } from '../state/createReviewSessionStore'

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createReviewUi(
  deps: Pick<
    ReturnType<typeof createPiDeps>,
    'notify' | 'setStatus' | 'custom' | 'createModelRuntime' | 'getScopedModels'
  > & {
    events: ReviewEvents
    store: Pick<ReviewSessionStore, 'list'>
  }
) {
  const { events, store } = deps

  let reviewUiBusy = false
  const runWithReviewUi = async <T>(params: {
    run: () => Promise<T>
  }): Promise<T> => {
    if (reviewUiBusy) {
      throw new Error('Review setup is already open')
    }
    reviewUiBusy = true
    try {
      return await params.run()
    } finally {
      reviewUiBusy = false
    }
  }

  const updateStatus = () => {
    const reviews = store.list()
    const status =
      reviews.length === 0
        ? undefined
        : reviews.length === 1
          ? '🔎 Review running · /review-cancel'
          : `🔎 ${reviews.length} reviews running · /review-cancel`
    deps.setStatus(status)
  }

  const unsubscribe = events.subscribe((event) => {
    switch (event.type) {
      case 'failed':
        deps.notify(`Review failed: ${messageFromError(event.error)}`, 'error')
        break
      case 'error':
        deps.notify(
          `Review event handling failed: ${event.failures
            .map(messageFromError)
            .join(', ')}`,
          'error'
        )
        break
      case 'started':
      case 'completed':
      case 'cancelled':
        break
    }
    updateStatus()
  })

  return {
    ui: {
      unsubscribe,
      showReviewForm: (form: ReviewFormData) =>
        runWithReviewUi({
          run: () =>
            deps.custom<ReviewFormResult | undefined>(
              (tui, theme, _kb, done) => {
                const container = new Container()
                container.addChild(
                  new DynamicBorder((s: string) => theme.fg('accent', s))
                )
                container.addChild(
                  new Text(theme.fg('accent', theme.bold('Review')), 1, 0)
                )
                let focused = false
                const modelSelector = createOpenModelSelector({
                  tui,
                  chooseFrom: form.chooseFrom,
                  getScopedModels: deps.getScopedModels,
                  createModelRuntime: deps.createModelRuntime,
                  notify: deps.notify,
                })

                const reviewForm = new ReviewForm({
                  form,
                  done,
                  openModelSelector: modelSelector.openModelSelector,
                  theme: {
                    cursor: (text) => theme.fg('accent', text),
                    label: (text, selected) =>
                      selected ? theme.fg('accent', text) : text,
                    value: (text, selected) =>
                      selected
                        ? theme.fg('accent', text)
                        : theme.fg('muted', text),
                    hint: (text) => theme.fg('dim', text),
                    selectList: {
                      selectedPrefix: (text) => theme.fg('accent', text),
                      selectedText: (text) => theme.fg('accent', text),
                      description: (text) => theme.fg('muted', text),
                      scrollInfo: (text) => theme.fg('dim', text),
                      noMatch: (text) => theme.fg('warning', text),
                    },
                  },
                })
                container.addChild(reviewForm)
                container.addChild(
                  new Text(
                    theme.fg(
                      'dim',
                      '↑↓ setting · ←→ change · enter list · ctrl+enter start · esc cancel'
                    ),
                    1,
                    0
                  )
                )
                container.addChild(
                  new DynamicBorder((s: string) => theme.fg('accent', s))
                )
                return {
                  get capturesViewportInput() {
                    return modelSelector.isActive()
                  },
                  get focused() {
                    return focused
                  },
                  set focused(value: boolean) {
                    focused = value
                    modelSelector.setFocused(value)
                  },
                  render: (w: number) =>
                    modelSelector.render(w) ?? container.render(w),
                  invalidate: () => {
                    if (modelSelector.isActive()) {
                      modelSelector.invalidate()
                    } else {
                      container.invalidate()
                    }
                  },
                  handleInput: (data: string) => {
                    if (modelSelector.handleInput(data)) return
                    // ponytail: ModelRuntime.create({ allowModelNetwork: false }) only reads local files; dropping keys briefly while opening is acceptable.
                    if (modelSelector.isOpening()) return
                    reviewForm.handleInput(data)
                    tui.requestRender()
                  },
                  dispose: () => {
                    modelSelector.dispose()
                  },
                }
              }
            ),
        }),
      runWithCancellableLoader: async <T>(args: {
        description: string
        run: (runArgs: { signal: AbortSignal }) => Promise<T>
      }): Promise<T> => {
        const outcome = await runWithReviewUi({
          run: () =>
            deps.custom<{ result: T } | { error: unknown }>(
              (tui, theme, _kb, done) => {
                const loader = new BorderedLoader(tui, theme, args.description)
                args
                  .run({ signal: loader.signal })
                  .then((result) => done({ result }))
                  .catch((error: unknown) => done({ error }))
                return loader
              }
            ),
        })
        if ('error' in outcome) throw outcome.error
        return outcome.result
      },
    },
  }
}
