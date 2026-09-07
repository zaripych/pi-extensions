import { faker } from '@faker-js/faker'
import type { Finding, ReviewOutput } from './reviewOutputSchema'

export function fakeFinding(params?: Partial<Finding>): Finding {
  return {
    title: faker.lorem.words({ min: 2, max: 4 }),
    body: faker.lorem.paragraph(),
    confidence_score: faker.number.float({ min: 0, max: 1 }),
    code_location: {
      absolute_file_path: faker.system.filePath(),
      line_range: {
        start: faker.number.int({ min: 1, max: 500 }),
        end: faker.number.int({ min: 1, max: 500 }),
      },
    },
    ...params,
  }
}

export function fakeReviewOutput(params?: Partial<ReviewOutput>): ReviewOutput {
  return {
    findings: [],
    overall_explanation: faker.lorem.sentence(),
    overall_confidence_score: faker.number.float({ min: 0, max: 1 }),
    ...params,
  }
}
