import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { registerReviewAuthor } from './src/registerReviewAuthor'
import { registerReviewCommand } from './src/register'

export default function (pi: ExtensionAPI) {
  registerReviewAuthor(pi)
  registerReviewCommand(pi)
}
