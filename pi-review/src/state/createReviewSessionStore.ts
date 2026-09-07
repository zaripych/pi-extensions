import type { ReviewEvent, ReviewEvents } from './createReviewEvents'

type ActiveReview = {
  id: string
  description: string
  controller: AbortController
}

export function createReviewSessionStore(params: { events: ReviewEvents }) {
  const reviews = new Map<string, ActiveReview>()
  const idleWaiters = new Set<() => void>()

  const settleIfIdle = () => {
    if (reviews.size > 0) return
    for (const resolve of idleWaiters) resolve()
    idleWaiters.clear()
  }

  const unsubscribe = params.events.subscribe((event: ReviewEvent) => {
    switch (event.type) {
      case 'started':
        reviews.set(event.id, {
          id: event.id,
          description: event.description,
          controller: event.controller,
        })
        return
      case 'completed':
      case 'cancelled':
      case 'failed':
        reviews.delete(event.id)
        settleIfIdle()
        return
      case 'error':
        return
    }
  })

  return {
    store: {
      unsubscribe,
      list: (): { id: string; description: string }[] => {
        return [...reviews.values()].map(({ id, description }) => ({
          id,
          description,
        }))
      },
      cancel: (id: string): void => {
        reviews.get(id)?.controller.abort()
      },
      abortAll: async (): Promise<void> => {
        for (const { controller } of reviews.values()) controller.abort()
        if (reviews.size === 0) return
        await new Promise<void>((resolve) => {
          idleWaiters.add(resolve)
        })
      },
    },
  }
}

export type ReviewSessionStore = ReturnType<
  typeof createReviewSessionStore
>['store']
