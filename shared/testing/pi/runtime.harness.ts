import { faker } from '@faker-js/faker'
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionUIContext,
  ModelRegistry,
  ToolInfo,
} from '@earendil-works/pi-coding-agent'
import { fromPartial } from '@total-typescript/shoehorn'

type SetupPiRuntimeHarnessDeps = {
  ui: ExtensionUIContext
  hasUI: () => boolean
  mode: () => ExtensionContext['mode']
  modelRegistry: () => ModelRegistry
  scopedModels: () => ExtensionContext['scopedModels']
  getToolNames: () => string[]
}

export async function setupPiRuntime(deps: SetupPiRuntimeHarnessDeps) {
  // Mirrors pi's loader: runtime-bound action methods (getAllTools,
  // setActiveTools, ...) throw during extension loading and only work once
  // the session runtime is bound. Tests enter the runtime phase by invoking
  // a runtime entry point (session_start, tool_call, or a command).
  let runtimeActive = false
  const activateRuntime = () => {
    runtimeActive = true
  }
  const assertRuntimeActive = () => {
    if (!runtimeActive) {
      throw new Error(
        'Extension runtime not initialized. Action methods cannot be called during extension loading.'
      )
    }
  }

  const getAllTools: ExtensionAPI['getAllTools'] = () => {
    assertRuntimeActive()
    return deps.getToolNames().map((name) => fromPartial<ToolInfo>({ name }))
  }

  const activeTools: string[] = deps.getToolNames()

  const setActiveTools: ExtensionAPI['setActiveTools'] = (toolNames) => {
    assertRuntimeActive()
    activeTools.splice(0, activeTools.length)
    activeTools.push(...toolNames)
  }

  const getActiveTools: ExtensionAPI['getActiveTools'] = () => {
    assertRuntimeActive()
    return [...activeTools]
  }

  const sendMessage: ExtensionAPI['sendMessage'] = () => {}

  const ctx = fromPartial<ExtensionContext>({
    ui: deps.ui,
    get hasUI() {
      return deps.hasUI()
    },
    cwd: faker.system.directoryPath(),
    modelRegistry: deps.modelRegistry(),
    get scopedModels() {
      return deps.scopedModels()
    },
    mode: deps.mode(),
  })

  return {
    ctx,
    activateRuntime,
    assertRuntimeActive,
    getAllTools,
    setActiveTools,
    getActiveTools,
    sendMessage,
  }
}
