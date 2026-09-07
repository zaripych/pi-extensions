import type { ReviewOutput } from '../output/reviewOutputSchema'

export type ReviewEvent =
  | {
      type: 'started'
      id: string
      description: string
      controller: AbortController
    }
  | { type: 'completed'; id: string; output: ReviewOutput; modelId: string }
  | { type: 'cancelled'; id: string }
  | { type: 'failed'; id: string; error: unknown }
  | { type: 'error'; failures: unknown[] }

type ReviewEventHandler = (event: ReviewEvent) => void

export function createReviewEvents() {
  const subscribers = new Set<ReviewEventHandler>()

  const events = {
    publish: (event: ReviewEvent) => {
      const failures: unknown[] = []
      for (const subscriber of subscribers) {
        try {
          subscriber(event)
        } catch (error) {
          failures.push(error)
        }
      }
      if (failures.length > 0 && event.type !== 'error') {
        events.publish({ type: 'error', failures })
      }
    },
    subscribe: (handler: ReviewEventHandler): (() => void) => {
      subscribers.add(handler)
      return () => {
        subscribers.delete(handler)
      }
    },
  }

  return { events }
}

export type ReviewEvents = ReturnType<typeof createReviewEvents>['events']
