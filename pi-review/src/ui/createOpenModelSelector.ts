import { ModelSelectorComponent } from '@earendil-works/pi-coding-agent'
import type { TUI } from '@earendil-works/pi-tui'
import type { createPiDeps } from '../createPiDeps'

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createOpenModelSelector(params: {
  tui: TUI
  chooseFrom: string[] | undefined
  getScopedModels: ReturnType<typeof createPiDeps>['getScopedModels']
  createModelRuntime: ReturnType<typeof createPiDeps>['createModelRuntime']
  notify: ReturnType<typeof createPiDeps>['notify']
}) {
  let activeModelSelector: ModelSelectorComponent | undefined
  let openingModelSelector = false
  let closed = false
  let focused = false

  const openModelSelector = (openParams: {
    currentModelId: string
    onSelect: (modelId: string) => void
  }) => {
    if (openingModelSelector || activeModelSelector) return
    openingModelSelector = true
    void params
      .createModelRuntime(openParams.currentModelId)
      .then(({ model, modelRuntime }) => {
        openingModelSelector = false
        if (closed) return
        let scopedModels = params.getScopedModels()
        if (params.chooseFrom && params.chooseFrom.length > 0) {
          const availableById = new Map(
            modelRuntime
              .getAvailableSnapshot()
              .map((candidate) => [
                `${candidate.provider}/${candidate.id}`,
                candidate,
              ])
          )
          scopedModels = params.chooseFrom.flatMap((id) => {
            const resolved = availableById.get(id)
            return resolved ? [{ model: resolved }] : []
          })
        }
        const selector = new ModelSelectorComponent(
          params.tui,
          model,
          modelRuntime,
          scopedModels,
          (selected) => {
            activeModelSelector = undefined
            openParams.onSelect(`${selected.provider}/${selected.id}`)
            params.tui.requestRender()
          },
          () => {
            activeModelSelector = undefined
            params.tui.requestRender()
          }
        )
        selector.focused = focused
        activeModelSelector = selector
        params.tui.requestRender()
      })
      .catch((error: unknown) => {
        openingModelSelector = false
        if (closed) return
        params.notify(
          `Failed to open model selector: ${messageFromError(error)}`,
          'error'
        )
      })
  }

  return {
    openModelSelector,
    isActive: () => activeModelSelector !== undefined,
    isOpening: () => openingModelSelector,
    setFocused: (value: boolean) => {
      focused = value
      if (activeModelSelector) activeModelSelector.focused = value
    },
    render: (width: number) => activeModelSelector?.render(width),
    invalidate: () => activeModelSelector?.invalidate(),
    handleInput: (data: string) => {
      if (!activeModelSelector) return false
      activeModelSelector.handleInput(data)
      params.tui.requestRender()
      return true
    },
    dispose: () => {
      closed = true
      activeModelSelector?.dispose()
      activeModelSelector = undefined
    },
  }
}
