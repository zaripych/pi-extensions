import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { createReviewEvents } from './createReviewEvents'

export const setupCreateReviewEvents = configureHarnesses(() => ({
  ...createReviewEvents(),
}))
