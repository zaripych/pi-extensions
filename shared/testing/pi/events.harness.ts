import type {
  BeforeAgentStartEvent,
  BeforeAgentStartEventResult,
  ExtensionContext,
  SessionShutdownEvent,
  SessionStartEvent,
  ToolCallEvent,
  ToolCallEventResult,
} from '@earendil-works/pi-coding-agent'
import { configureHarnesses } from 'foundation/testing/harness/configureHarnesses'
import { setupPiRuntime } from './runtime.harness'

type ToolCallListener = (
  event: ToolCallEvent,
  ctx: ExtensionContext
) => ToolCallEventResult | undefined | Promise<ToolCallEventResult | undefined>

type SessionStartListener = (
  event: SessionStartEvent,
  ctx: ExtensionContext
) => undefined | Promise<undefined>

type BeforeAgentStartListener = (
  event: BeforeAgentStartEvent,
  ctx: ExtensionContext
) =>
  | BeforeAgentStartEventResult
  | undefined
  | Promise<BeforeAgentStartEventResult | undefined>

function isToolCallListener(value: unknown): value is ToolCallListener {
  return typeof value === 'function'
}

function isSessionStartListener(value: unknown): value is SessionStartListener {
  return typeof value === 'function'
}

type SessionShutdownListener = (
  event: SessionShutdownEvent,
  ctx: ExtensionContext
) => undefined | Promise<undefined>

function isSessionShutdownListener(
  value: unknown
): value is SessionShutdownListener {
  return typeof value === 'function'
}

function isBeforeAgentStartListener(
  value: unknown
): value is BeforeAgentStartListener {
  return typeof value === 'function'
}

export const setupPiEvents = configureHarnesses(
  setupPiRuntime,
  async (userDeps) => {
    const { ctx, activateRuntime } = userDeps
    const toolCallListeners: ToolCallListener[] = []
    const sessionStartListeners: SessionStartListener[] = []
    const sessionShutdownListeners: SessionShutdownListener[] = []
    const beforeAgentStartListeners: BeforeAgentStartListener[] = []

    function on(event: 'tool_call', handler: ToolCallListener): void
    function on(event: 'session_start', handler: SessionStartListener): void
    function on(
      event: 'session_shutdown',
      handler: SessionShutdownListener
    ): void
    function on(
      event: 'before_agent_start',
      handler: BeforeAgentStartListener
    ): void
    function on(event: string, handler: unknown): void {
      if (event === 'tool_call' && isToolCallListener(handler)) {
        toolCallListeners.push(handler)
        return
      }
      if (event === 'session_start' && isSessionStartListener(handler)) {
        sessionStartListeners.push(handler)
        return
      }
      if (event === 'session_shutdown' && isSessionShutdownListener(handler)) {
        sessionShutdownListeners.push(handler)
        return
      }
      if (
        event === 'before_agent_start' &&
        isBeforeAgentStartListener(handler)
      ) {
        beforeAgentStartListeners.push(handler)
      }
    }

    async function toolCall(
      event: ToolCallEvent
    ): Promise<ToolCallEventResult | undefined> {
      activateRuntime()
      let last: ToolCallEventResult | undefined
      for (const listener of toolCallListeners) {
        last = await listener(event, ctx)
      }
      return last
    }

    async function sessionStart(event: SessionStartEvent): Promise<void> {
      activateRuntime()
      for (const listener of sessionStartListeners) {
        await listener(event, ctx)
      }
    }

    async function sessionShutdown(event: SessionShutdownEvent): Promise<void> {
      activateRuntime()
      for (const listener of sessionShutdownListeners) {
        await listener(event, ctx)
      }
    }

    // Mirrors pi chaining before_agent_start systemPrompt replacements: each
    // listener that returns a systemPrompt replaces it for the next listener.
    async function beforeAgentStart(
      event: BeforeAgentStartEvent
    ): Promise<string> {
      activateRuntime()
      let systemPrompt = event.systemPrompt
      for (const listener of beforeAgentStartListeners) {
        const result = await listener({ ...event, systemPrompt }, ctx)
        if (result?.systemPrompt !== undefined) {
          systemPrompt = result.systemPrompt
        }
      }
      return systemPrompt
    }

    return { on, toolCall, sessionStart, sessionShutdown, beforeAgentStart }
  }
)
