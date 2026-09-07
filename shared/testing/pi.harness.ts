import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent'
import type { ModelRegistry } from '@earendil-works/pi-coding-agent'
import { fromPartial } from '@total-typescript/shoehorn'
import { configureDependencies } from 'foundation/testing/harness/configureDependencies'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { setupPiUi } from './pi/ui.harness'
import { setupPiRuntime } from './pi/runtime.harness'
import { setupPiEvents } from './pi/events.harness'
import { setupPiCommands } from './pi/commands.harness'
import { fakeModel, fakeModelRegistry } from './pi/fakes'

const defaultTestDeps: {
  getFlag: ExtensionAPI['getFlag']
  hasUI: () => boolean
  getToolNames: () => string[]
  mode: () => ExtensionContext['mode']
  modelRegistry: () => ModelRegistry
  scopedModels: () => ExtensionContext['scopedModels']
} = {
  getFlag: () => undefined,
  hasUI: () => true,
  getToolNames: () => ['read', 'grep', 'find', 'ls', 'write', 'edit', 'bash'],
  mode: () => 'tui',
  modelRegistry: () => fakeModelRegistry(),
  scopedModels: () => [],
}

/** Raw key sequences for pressKey and handleInput tests. */
export const Keys = {
  escape: '\x1b',
  tab: '\t',
  shiftTab: '\x1b[Z',
  enter: '\r',
  ctrlEnter: '\x1b[13;5u',
  up: '\x1b[A',
  down: '\x1b[B',
  right: '\x1b[C',
  left: '\x1b[D',
} as const

export const setupPiHarness = configureHarnesses(
  { inferTypesFrom: { defaultDeps: defaultTestDeps } },
  async (userDeps) => configureDependencies({ userDeps }, defaultTestDeps),
  setupPiUi,
  setupPiRuntime,
  setupPiEvents,
  setupPiCommands,
  async (userDeps) => {
    const {
      getFlag,
      on,
      registerCommand,
      getAllTools,
      setActiveTools,
      getActiveTools,
      registerMessageRenderer,
      sendMessage,
    } = userDeps

    const registerFlag: ExtensionAPI['registerFlag'] = () => {}

    const pi = fromPartial<ExtensionAPI>({
      registerFlag,
      registerCommand,
      registerMessageRenderer,
      getFlag,
      on,
      getAllTools,
      setActiveTools,
      getActiveTools,
      sendMessage,
    })

    return {
      pi,
      Keys,
      fakeModel,
    }
  }
)

// oxlint-disable-next-line no-barrel-file -- backward compatibility for fakes consumers; remove once they import from './pi/fakes' directly
export * from './pi/fakes'
