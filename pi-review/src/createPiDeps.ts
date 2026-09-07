import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionUIContext,
} from '@earendil-works/pi-coding-agent'
import type { ReviewOutput } from './output/reviewOutputSchema'
import { createModelRuntimeFromModelRegistry } from './createModelRuntimeFromModelRegistry'

const defaultDeps = { createModelRuntimeFromModelRegistry }

export function createPiDeps(
  params: {
    pi: Pick<ExtensionAPI, 'sendMessage'>
    ctx: Pick<ExtensionContext, 'ui' | 'modelRegistry' | 'scopedModels'>
  },
  deps = defaultDeps
) {
  const { pi, ctx } = params
  const custom: ExtensionUIContext['custom'] = (factory, options) =>
    ctx.ui.custom(factory, options)
  return {
    notify: (message: string, level: 'info' | 'warning' | 'error') =>
      ctx.ui.notify(message, level),
    setStatus: (status: string | undefined) =>
      ctx.ui.setStatus('review', status),
    custom,
    select: (title: string, options: string[]) => ctx.ui.select(title, options),
    sendMessage: (message: {
      customType: string
      content: string
      display: boolean
      details: ReviewOutput & { modelId: string }
    }) => pi.sendMessage(message, { deliverAs: 'followUp' }),
    createModelRuntime: deps.createModelRuntimeFromModelRegistry({
      modelRegistry: ctx.modelRegistry,
    }),
    getScopedModels: () => ctx.scopedModels,
  }
}

createPiDeps.defaultDeps = defaultDeps
