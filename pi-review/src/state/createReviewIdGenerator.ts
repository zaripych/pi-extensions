export function createReviewIdGenerator() {
  let nextReviewId = 1
  return {
    generateReviewId: () => `review-${nextReviewId++}`,
  }
}
