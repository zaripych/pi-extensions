import { addAbortListener } from 'node:events'
import type { Api, Model } from '@earendil-works/pi-ai'
import {
  createAgentSession,
  DefaultResourceLoader,
  getAgentDir,
  type ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent'
import { getPiSystemPrompt } from '../config/defaults'
import type { ReviewConfig } from '../config/validateConfig'
import { extractReviewOutput } from '../output/extractReviewOutput'
import { filterFindings } from '../output/filterFindings'
import type { ReviewOutput } from '../output/reviewOutputSchema'
import { finishReviewTool } from './finishReviewTool'
import { reviewerGitTool } from './reviewerGitTool'
import { runClaudeReviewSession } from './runClaudeReviewSession'

type ReviewSessionParams = {
  config: ReviewConfig
  cwd: string
  modelId: string
  createModelRuntime: (modelId: string) => Promise<{
    model: Model<Api> | undefined
    modelRuntime: ModelRuntime
  }>
  taskPrompt: string
  includeAgentsMd?: boolean
  signal?: AbortSignal
}

type ReviewSessionResult =
  | { output: ReviewOutput }
  | { error: string }
  | { cancelled: true }

const defaultDeps = {
  runClaudeReviewSession,
  createAgentSession,
  createSessionManager: (cwd: string) => SessionManager.create(cwd),
}

function formatSessionError(params: {
  errorMessage: string | undefined
  sessionId: string
  sessionFile: string | undefined
}): string | undefined {
  if (!params.errorMessage) return undefined
  const lines = [params.errorMessage, '']
  lines.push(`Session: ${params.sessionId}`)
  if (params.sessionFile) {
    lines.push(`Session file: ${params.sessionFile}`)
  }
  return lines.join('\n')
}

function parseAnthropicModelId(modelId: string): string | undefined {
  if (!modelId.startsWith('anthropic/')) return undefined
  const id = modelId.slice('anthropic/'.length)
  return id.length > 0 ? id : undefined
}

async function runPiReviewSession(
  params: ReviewSessionParams,
  deps: typeof defaultDeps
): Promise<ReviewSessionResult> {
  const { config, cwd, modelId, taskPrompt } = params

  if (params.signal?.aborted) {
    return { cancelled: true }
  }

  const { model, modelRuntime } = await params.createModelRuntime(modelId)
  if (!model) {
    throw new Error(`Model not found: ${modelId}`)
  }

  const agentDir = getAgentDir()
  const systemPromptContent = await getPiSystemPrompt()

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noContextFiles: !params.includeAgentsMd,
    systemPromptOverride: () => systemPromptContent,
  })

  await loader.reload()

  const sessionManager = deps.createSessionManager(cwd)

  const { session } = await deps.createAgentSession({
    cwd,
    agentDir,
    model,
    thinkingLevel: 'high',
    tools: [...config.tools, 'reviewer-git', 'finish-review'],
    customTools: [reviewerGitTool, finishReviewTool],
    resourceLoader: loader,
    sessionManager,
    settingsManager: SettingsManager.inMemory(),
    modelRuntime,
  })

  const toolEndEvents: {
    type: string
    toolName?: string
    result?: unknown
    isError?: boolean
  }[] = []
  let sessionError: string | undefined

  const unsubscribe = session.subscribe((event) => {
    if (event.type === 'tool_execution_end') {
      toolEndEvents.push({
        type: event.type,
        toolName: event.toolName,
        result: event.result,
        isError: event.isError,
      })
    } else if (event.type === 'agent_end') {
      for (const message of event.messages) {
        if (
          'stopReason' in message &&
          message.stopReason === 'error' &&
          'errorMessage' in message &&
          typeof message.errorMessage === 'string'
        ) {
          sessionError = message.errorMessage
        }
      }
    }
  })

  let abortPromise: Promise<void> | undefined

  await using _session = {
    async [Symbol.asyncDispose]() {
      unsubscribe()
      await abortPromise?.catch(() => undefined)
      session.dispose()
    },
  }

  using _abortListener = params.signal
    ? addAbortListener(params.signal, () => {
        abortPromise = session.abort()
      })
    : undefined

  if (params.signal?.aborted) {
    return { cancelled: true }
  }

  try {
    await session.prompt(taskPrompt)
  } catch (error) {
    if (params.signal?.aborted) {
      return { cancelled: true }
    }
    throw error
  }

  if (params.signal?.aborted) {
    return { cancelled: true }
  }

  const rootEntry = session.sessionManager.getEntries()[0]
  if (rootEntry) {
    session.sessionManager.appendLabelChange(rootEntry.id, 'review')
  }

  const output = extractReviewOutput(toolEndEvents)
  if (!output) {
    const error =
      formatSessionError({
        errorMessage: sessionError,
        sessionId: sessionManager.getSessionId(),
        sessionFile: sessionManager.getSessionFile(),
      }) ?? 'Reviewer produced no structured output.'
    return { error }
  }
  return { output: filterFindings({ output, thresholds: config.thresholds }) }
}

export async function runReviewSession(
  params: ReviewSessionParams,
  deps = defaultDeps
): Promise<ReviewSessionResult> {
  const claudeModelId = params.config.useClaudeCli
    ? parseAnthropicModelId(params.modelId)
    : undefined

  if (claudeModelId !== undefined) {
    const cliResult = await deps.runClaudeReviewSession({
      config: params.config,
      cwd: params.cwd,
      claudeModelId,
      taskPrompt: params.taskPrompt,
      includeAgentsMd: params.includeAgentsMd,
      signal: params.signal,
    })

    if (!('notFound' in cliResult)) {
      return cliResult
    }
  }

  return runPiReviewSession(params, deps)
}

runReviewSession.defaultDeps = defaultDeps
