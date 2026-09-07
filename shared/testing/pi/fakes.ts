import type {
  BashToolCallEvent,
  BeforeAgentStartEvent,
  ModelRegistry,
  ModelRuntime,
  ReadToolCallEvent,
  SessionShutdownEvent,
  SessionStartEvent,
  ToolCallEvent,
  WriteToolCallEvent,
} from '@earendil-works/pi-coding-agent'
import type { Api, Model } from '@earendil-works/pi-ai'
import { faker } from '@faker-js/faker'
import { fromPartial } from '@total-typescript/shoehorn'

const MODEL_CATALOG: Record<string, string[]> = {
  anthropic: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'],
  openai: ['gpt-5.2', 'gpt-5-mini', 'o4-mini'],
  google: ['gemini-3-pro', 'gemini-3-flash'],
}

/** A realistic model; override provider and/or id as needed. */
export function fakeModel(params?: {
  provider?: string
  id?: string
}): Model<Api> {
  const provider =
    params?.provider ?? faker.helpers.arrayElement(Object.keys(MODEL_CATALOG))
  const id =
    params?.id ??
    faker.helpers.arrayElement(
      MODEL_CATALOG[provider] ?? [
        `${provider}-${faker.string.alphanumeric(6).toLowerCase()}`,
      ]
    )
  return fromPartial<Model<Api>>({
    id,
    name: id,
    api: 'openai-completions',
    provider,
    baseUrl: `https://api.${provider}.com/v1`,
    reasoning: false,
    input: ['text'],
    cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    contextWindow: 200_000,
    maxTokens: 64_000,
  })
}

/** A model registry exposing the given (or a single random) model. */
export function fakeModelRegistry(params?: {
  models?: Model<Api>[]
}): ModelRegistry {
  return fromPartial<ModelRegistry>({
    getAvailable: () => params?.models ?? [fakeModel()],
    getRegisteredProviderIds: () => [],
    getRegisteredNativeProvider: () => undefined,
    getRegisteredProviderConfig: () => undefined,
  })
}

/** A model runtime exposing the given (or a single random) model. */
export function fakeModelRuntime(params?: {
  models?: Model<Api>[]
}): ModelRuntime {
  const models = params?.models ?? [fakeModel()]
  return fromPartial<ModelRuntime>({
    getAvailableSnapshot: () => models,
    getModel: (provider: string, id: string) =>
      models.find((m) => m.provider === provider && m.id === id),
    refresh: async () => ({ aborted: false, errors: new Map() }),
    getError: () => undefined,
  })
}

export function fakeBashToolCallEvent(params: {
  command: string
}): BashToolCallEvent {
  return {
    type: 'tool_call',
    toolCallId: faker.string.uuid(),
    toolName: 'bash',
    input: { command: params.command },
  }
}

export function fakeWriteToolCallEvent(): WriteToolCallEvent {
  return {
    type: 'tool_call',
    toolCallId: faker.string.uuid(),
    toolName: 'write',
    input: {
      path: faker.system.filePath(),
      content: faker.lorem.paragraph(),
    },
  }
}

export function fakeToolCallEvent(params: {
  toolName: string
  input?: Record<string, unknown>
}): ToolCallEvent {
  return fromPartial<ToolCallEvent>({
    type: 'tool_call',
    toolCallId: faker.string.uuid(),
    toolName: params.toolName,
    input: params.input ?? {},
  })
}

export function fakeReadToolCallEvent(): ReadToolCallEvent {
  return {
    type: 'tool_call',
    toolCallId: faker.string.uuid(),
    toolName: 'read',
    input: { path: faker.system.filePath() },
  }
}

export function fakeSessionStartEvent(): SessionStartEvent {
  return { type: 'session_start', reason: 'startup' }
}

export function fakeSessionShutdownEvent(): SessionShutdownEvent {
  return { type: 'session_shutdown', reason: 'quit' }
}

export function fakeBeforeAgentStartEvent(params?: {
  systemPrompt?: string
}): BeforeAgentStartEvent {
  return fromPartial<BeforeAgentStartEvent>({
    type: 'before_agent_start',
    prompt: faker.lorem.sentence(),
    systemPrompt: params?.systemPrompt ?? faker.lorem.paragraph(),
  })
}
