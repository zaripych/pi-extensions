import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from '@earendil-works/pi-coding-agent'
import { fromPartial } from '@total-typescript/shoehorn'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { setupPiRuntime } from './runtime.harness'

type RegisterCommandOptions = Parameters<ExtensionAPI['registerCommand']>[1]
type RegisteredCommand = {
  name: string
  options: RegisterCommandOptions
}

export const setupPiCommands = configureHarnesses(
  setupPiRuntime,
  async (userDeps) => {
    const { ctx, activateRuntime } = userDeps
    const registeredCommands = new Map<string, RegisteredCommand>()

    const registerCommand: ExtensionAPI['registerCommand'] = (
      name,
      options
    ) => {
      registeredCommands.set(name, { name, options })
    }

    async function completeCommand(name: string, prefix: string) {
      const command = registeredCommands.get(name)
      if (command === undefined) {
        throw new Error(`No command registered with name "${name}"`)
      }
      const provider = command.options.getArgumentCompletions
      if (provider === undefined) return undefined
      return provider(prefix)
    }

    async function runCommand(params: {
      name: string
      args?: string
    }): Promise<void> {
      activateRuntime()
      const command = registeredCommands.get(params.name)
      if (command === undefined) {
        throw new Error(`No command registered with name "${params.name}"`)
      }
      const commandCtx = fromPartial<ExtensionCommandContext>({
        ui: ctx.ui,
        get hasUI() {
          return ctx.hasUI
        },
        cwd: ctx.cwd,
        mode: ctx.mode,
        modelRegistry: ctx.modelRegistry,
        get scopedModels() {
          return ctx.scopedModels
        },
      })
      await command.options.handler(params.args ?? '', commandCtx)
    }

    return {
      registeredCommands,
      registerCommand,
      completeCommand,
      runCommand,
    }
  }
)
