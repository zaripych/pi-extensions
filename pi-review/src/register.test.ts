import { join } from 'node:path'
import dedent from 'dedent'
import { combineHarnesses } from 'foundation/testing/harness/combineHarnesses'
import {
  fakeModel,
  fakeModelRegistry,
  fakeModelRuntime,
  fakeSessionShutdownEvent,
  fakeSessionStartEvent,
} from 'shared/testing/pi/fakes'
import { expect, it, vi } from 'vitest'
import { fakeFinding, fakeReviewOutput } from './output/reviewOutput.fakes'
import { setupRegisterReviewCommand } from './register.harness'

const yaml = dedent

const setup = combineHarnesses(setupRegisterReviewCommand)

const reviewParams = {
  target: { type: 'uncommitted' as const },
  modelId: 'openai/gpt-4o',
}

const sessionCancelsOnAbort = ({ signal }: { signal?: AbortSignal }) =>
  new Promise<{ cancelled: true }>((resolve) => {
    signal?.addEventListener('abort', () => resolve({ cancelled: true }))
  })

it('does not start a review when the user cancels setup', async () => {
  await using harness = await setup()
  const {
    Keys,
    acquireReviewSnapshot,
    pressKey,
    runCommand,
    runReviewSession,
    sendMessage,
    statuses,
    waitForTextToAppear,
    withOperationInBackground,
  } = harness

  await withOperationInBackground({
    operation: () => runCommand({ name: 'review' }),
    interaction: async () => {
      await waitForTextToAppear({ text: 'Ctrl+Enter' })
      pressKey(Keys.escape)
    },
  })

  expect(acquireReviewSnapshot).not.toHaveBeenCalled()
  expect(runReviewSession).not.toHaveBeenCalled()
  expect(sendMessage).not.toHaveBeenCalled()
  expect(statuses).toEqual([])
})

it('selects a model from pi ModelSelectorComponent scoped to chooseFrom', async () => {
  const defaultModel = fakeModel({ provider: 'openai', id: 'gpt-4o' })
  const secondChoice = fakeModel({
    provider: 'google',
    id: 'gemini-2.5-pro',
  })
  const unscopedModel = fakeModel({
    provider: 'anthropic',
    id: 'claude-sonnet-4-5',
  })
  const models = [defaultModel, secondChoice, unscopedModel]
  const fakeRuntime = fakeModelRuntime({ models })
  await using harness = await setup({
    hasUncommittedChanges: async () => true,
    modelRegistry: () => fakeModelRegistry({ models }),
    scopedModels: () => [{ model: unscopedModel }],
    createModelRuntimeFromModelRegistry: () => async (modelId) => {
      const [provider, ...rest] = modelId.split('/')
      return {
        model: models.find(
          (m) => m.provider === provider && m.id === rest.join('/')
        ),
        modelRuntime: fakeRuntime,
      }
    },
  })
  const {
    Keys,
    configPath,
    pressKey,
    runCommand,
    runReviewSession,
    waitForReviewToFinish,
    waitForTextToAppear,
    withOperationInBackground,
    writeFile,
  } = harness
  await writeFile(
    configPath,
    yaml`
      model:
        chooseFrom:
          - openai/gpt-4o
          - google/gemini-2.5-pro
    `
  )

  await withOperationInBackground({
    operation: () => runCommand({ name: 'review' }),
    interaction: async () => {
      await waitForTextToAppear({ text: 'Ctrl+Enter' })
      pressKey(Keys.down)
      pressKey(Keys.down)
      pressKey(Keys.enter)
      await waitForTextToAppear({ text: 'Model Name:' })
      pressKey(Keys.down)
      pressKey(Keys.enter)
      await waitForTextToAppear({ text: 'google/gemini-2.5-pro' })
      pressKey(Keys.ctrlEnter)
    },
  })
  await waitForReviewToFinish()

  expect(runReviewSession).toHaveBeenCalledWith(
    expect.objectContaining({
      modelId: 'google/gemini-2.5-pro',
    })
  )
})

it('defaults model selector scope to scopedModels when chooseFrom is empty', async () => {
  const unscopedDefault = fakeModel({
    provider: 'anthropic',
    id: 'claude-sonnet-4-5',
  })
  const scopedChoice = fakeModel({ provider: 'openai', id: 'gpt-4o' })
  const otherUnscoped = fakeModel({
    provider: 'google',
    id: 'gemini-2.5-pro',
  })
  const models = [unscopedDefault, scopedChoice, otherUnscoped]
  const fakeRuntime = fakeModelRuntime({ models })
  await using harness = await setup({
    hasUncommittedChanges: async () => true,
    modelRegistry: () => fakeModelRegistry({ models }),
    scopedModels: () => [{ model: scopedChoice }],
    createModelRuntimeFromModelRegistry: () => async (modelId) => {
      const [provider, ...rest] = modelId.split('/')
      return {
        model: models.find(
          (m) => m.provider === provider && m.id === rest.join('/')
        ),
        modelRuntime: fakeRuntime,
      }
    },
  })
  const {
    Keys,
    pressKey,
    runCommand,
    runReviewSession,
    waitForReviewToFinish,
    waitForTextToAppear,
    withOperationInBackground,
  } = harness

  await withOperationInBackground({
    operation: () => runCommand({ name: 'review' }),
    interaction: async () => {
      await waitForTextToAppear({ text: 'Ctrl+Enter' })
      pressKey(Keys.down)
      pressKey(Keys.down)
      pressKey(Keys.enter)
      await waitForTextToAppear({ text: 'Model Name:' })
      pressKey(Keys.enter)
      await waitForTextToAppear({ text: 'openai/gpt-4o' })
      pressKey(Keys.ctrlEnter)
    },
  })
  await waitForReviewToFinish()

  expect(runReviewSession).toHaveBeenCalledWith(
    expect.objectContaining({
      modelId: 'openai/gpt-4o',
    })
  )
})

it('starts a review when the user submits the review form', async () => {
  await using harness = await setup()
  const {
    Keys,
    pressKey,
    runCommand,
    runReviewSession,
    sendMessage,
    waitForReviewToFinish,
    waitForTextToAppear,
    withOperationInBackground,
  } = harness

  await withOperationInBackground({
    operation: () =>
      runCommand({ name: 'review', args: 'check error handling' }),
    interaction: async () => {
      await waitForTextToAppear({ text: 'Ctrl+Enter' })
      pressKey(Keys.ctrlEnter)
    },
  })
  await waitForReviewToFinish()

  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(runReviewSession).toHaveBeenCalledWith(
    expect.objectContaining({
      taskPrompt: expect.stringContaining('check error handling'),
    })
  )
})

it('reviews in the background and delivers the result to the conversation', async () => {
  const output = fakeReviewOutput()
  let completeSession: () => void = () => {}
  await using harness = await setup({
    collectReviewParams: async () => ({
      target: { type: 'uncommitted' },
      modelId: 'openai/gpt-4o',
    }),
    runReviewSession: ({ signal }) =>
      new Promise((resolve) => {
        completeSession = () => resolve({ output })
        signal?.addEventListener('abort', () => resolve({ cancelled: true }))
      }),
  })
  const { runCommand, sendMessage, statuses, waitForReviewToFinish } = harness

  await runCommand({ name: 'review' })
  completeSession()
  await waitForReviewToFinish()

  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      customType: 'review',
      content: expect.stringContaining(output.overall_explanation),
      display: true,
      details: { ...output, modelId: 'openai/gpt-4o' },
    }),
    { deliverAs: 'followUp' }
  )
  expect(statuses).toEqual([
    { key: 'review', status: '🔎 Review running · /review-cancel' },
    { key: 'review', status: undefined },
  ])
})

it('maps finding paths from the snapshot back to the working directory', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
    acquireReviewSnapshot: async () => ({
      cwd: '/test/review-snapshot',
      async [Symbol.asyncDispose]() {},
    }),
    runReviewSession: async () => ({
      output: fakeReviewOutput({
        findings: [
          fakeFinding({
            code_location: {
              absolute_file_path: '/test/review-snapshot/src/file.ts',
              line_range: { start: 1, end: 1 },
            },
          }),
        ],
      }),
    }),
  })
  const { runCommand, sendMessage, waitForReviewToFinish } = harness

  await runCommand({ name: 'review' })
  await waitForReviewToFinish()

  expect(sendMessage.mock.calls[0]?.[0]).toEqual(
    expect.objectContaining({
      details: expect.objectContaining({
        findings: [
          expect.objectContaining({
            code_location: expect.objectContaining({
              absolute_file_path: join(harness.ctx.cwd, 'src/file.ts'),
            }),
          }),
        ],
      }),
    })
  )
})

it('notifies and clears the status when the review fails', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
    runReviewSession: async () => ({ error: 'Model not found' }),
  })
  const {
    notifications,
    runCommand,
    sendMessage,
    statuses,
    waitForReviewToFinish,
  } = harness

  await runCommand({ name: 'review' })
  await waitForReviewToFinish()

  expect(notifications).toContainEqual({
    message: 'Review failed: Model not found',
    level: 'error',
  })
  expect(sendMessage).not.toHaveBeenCalled()
  expect(statuses.at(-1)).toEqual({ key: 'review', status: undefined })
})

it('notifies when delivering the result fails', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
  })
  const { notifications, runCommand, waitForReviewToFinish } = harness
  harness.pi.sendMessage.mockImplementationOnce(() => {
    throw new Error('delivery failed')
  })

  await runCommand({ name: 'review' })
  await waitForReviewToFinish()

  expect(notifications).toContainEqual({
    message: 'Review failed: delivery failed',
    level: 'error',
  })
})

it('delivers the review result when the command resolves in print mode', async () => {
  const output = fakeReviewOutput()
  await using harness = await setup({
    mode: () => 'print',
    modelRegistry: () =>
      fakeModelRegistry({
        models: [fakeModel({ provider: 'openai', id: 'gpt-4o' })],
      }),
    runReviewSession: async () => ({ output }),
  })
  const { runCommand, sendMessage } = harness

  await runCommand({ name: 'review' })

  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      customType: 'review',
      content: expect.stringContaining(output.overall_explanation),
      display: true,
      details: { ...output, modelId: 'openai/gpt-4o' },
    }),
    { deliverAs: 'followUp' }
  )
})

it('warns when the review config is invalid and still runs the review', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
  })
  const {
    configPath,
    notifications,
    runCommand,
    sendMessage,
    waitForReviewToFinish,
    writeFile,
  } = harness
  await writeFile(configPath, 'model: 42\n')

  await runCommand({ name: 'review' })
  await waitForReviewToFinish()

  expect(notifications).toContainEqual({
    message: expect.stringContaining('model'),
    level: 'warning',
  })
  expect(notifications).toContainEqual({
    message: expect.stringContaining(configPath),
    level: 'warning',
  })
  expect(sendMessage).toHaveBeenCalledTimes(1)
})

it('sends the reviewer the selected instructions and the target prompt', async () => {
  await using harness = await setup({
    collectReviewParams: async () => ({
      target: { type: 'baseBranch' as const, branch: 'main' },
      modelId: 'openai/gpt-4o',
      reviewInstructions: {
        path: 'docs/security.review.md',
        content: 'Focus on authentication flows.',
      },
    }),
    getMergeBase: async () => 'abc1234',
  })
  const { notifications, runCommand, runReviewSession } = harness

  await runCommand({ name: 'review' })

  expect(notifications).toContainEqual({
    message: 'Using review instructions: docs/security.review.md',
    level: 'info',
  })
  expect(runReviewSession).toHaveBeenCalledWith(
    expect.objectContaining({
      taskPrompt: expect.stringContaining('Focus on authentication flows.'),
    })
  )
  expect(runReviewSession).toHaveBeenCalledWith(
    expect.objectContaining({
      taskPrompt: expect.stringContaining("the base branch 'main'"),
    })
  )
  expect(runReviewSession).toHaveBeenCalledWith(
    expect.objectContaining({
      taskPrompt: expect.stringContaining('abc1234'),
    })
  )
})

it('falls back to the bundled correctness instructions', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
  })
  const { notifications, runCommand, runReviewSession } = harness

  await runCommand({ name: 'review' })

  expect(notifications).toContainEqual({
    message: 'Using review instructions: Correctness',
    level: 'info',
  })
  expect(runReviewSession).toHaveBeenCalledWith(
    expect.objectContaining({
      taskPrompt: expect.stringContaining('# Correctness review instructions'),
    })
  )
})

it('notifies when no review is running to cancel', async () => {
  await using harness = await setup()
  const { notifications, runCommand } = harness

  await runCommand({ name: 'review-cancel' })

  expect(notifications).toContainEqual({
    message: 'No reviews are running.',
    level: 'info',
  })
})

it('cancels the running review without asking which one', async () => {
  const disposeSnapshot = vi.fn(async () => {})
  await using harness = await setup({
    collectReviewParams: async () => ({
      target: { type: 'uncommitted' },
      modelId: 'openai/gpt-4o',
    }),
    acquireReviewSnapshot: async () => ({
      cwd: '/test/review-snapshot',
      [Symbol.asyncDispose]: disposeSnapshot,
    }),
    runReviewSession: sessionCancelsOnAbort,
  })
  const {
    notifications,
    runCommand,
    selectPrompts,
    statuses,
    waitForReviewToFinish,
    sendMessage,
  } = harness

  await runCommand({ name: 'review' })
  await runCommand({ name: 'review-cancel' })
  await waitForReviewToFinish()

  expect(selectPrompts).toEqual([])
  expect(notifications).toContainEqual({
    message: 'Cancelling Uncommitted changes · openai/gpt-4o...',
    level: 'info',
  })
  expect(disposeSnapshot).toHaveBeenCalledTimes(1)
  expect(statuses.at(-1)).toEqual({ key: 'review', status: undefined })
  expect(sendMessage).not.toHaveBeenCalled()
})

it('asks which review to cancel and cancels only the selected one', async () => {
  const disposeFirst = vi.fn(async () => {})
  const disposeSecond = vi.fn(async () => {})
  await using harness = await setup({
    collectReviewParams: async () => ({
      target: { type: 'uncommitted' },
      modelId: 'openai/gpt-4o',
    }),
    respondToSelect: (_title, options) => options[1],
    runReviewSession: sessionCancelsOnAbort,
  })
  const {
    acquireReviewSnapshot,
    runCommand,
    selectPrompts,
    statuses,
    waitForReviewToFinish,
  } = harness
  acquireReviewSnapshot
    .mockResolvedValueOnce({
      cwd: '/test/review-snapshot-1',
      [Symbol.asyncDispose]: disposeFirst,
    })
    .mockResolvedValueOnce({
      cwd: '/test/review-snapshot-2',
      [Symbol.asyncDispose]: disposeSecond,
    })

  await runCommand({ name: 'review' })
  await runCommand({ name: 'review' })
  await runCommand({ name: 'review-cancel' })
  await waitForReviewToFinish()

  expect(selectPrompts).toEqual([
    {
      title: 'Cancel review',
      options: [
        'Uncommitted changes · openai/gpt-4o (review-1)',
        'Uncommitted changes · openai/gpt-4o (review-2)',
      ],
    },
  ])
  expect(disposeFirst).not.toHaveBeenCalled()
  expect(disposeSecond).toHaveBeenCalledTimes(1)
  expect(statuses.at(-1)).toEqual({
    key: 'review',
    status: '🔎 Review running · /review-cancel',
  })
})

it('aborts running reviews on shutdown and ignores /review until a new session starts', async () => {
  const disposeSnapshot = vi.fn(async () => {})
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
    acquireReviewSnapshot: async () => ({
      cwd: '/test/review-snapshot',
      [Symbol.asyncDispose]: disposeSnapshot,
    }),
    runReviewSession: sessionCancelsOnAbort,
  })
  const {
    acquireReviewSnapshot,
    runCommand,
    sessionShutdown,
    statuses,
    waitForReviewToFinish,
  } = harness

  await runCommand({ name: 'review' })
  await sessionShutdown(fakeSessionShutdownEvent())
  await waitForReviewToFinish()
  await runCommand({ name: 'review' })

  expect(disposeSnapshot).toHaveBeenCalledTimes(1)
  expect(statuses.at(-1)).toEqual({ key: 'review', status: undefined })
  expect(acquireReviewSnapshot).toHaveBeenCalledTimes(1)
})

it('accepts reviews again after a new session starts', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
  })
  const {
    runCommand,
    runReviewSession,
    sendMessage,
    sessionShutdown,
    sessionStart,
    waitForReviewToFinish,
  } = harness

  await sessionShutdown(fakeSessionShutdownEvent())
  await sessionStart(fakeSessionStartEvent())
  await runCommand({ name: 'review' })
  await waitForReviewToFinish()

  expect(runReviewSession).toHaveBeenCalledTimes(1)
  expect(sendMessage).toHaveBeenCalledTimes(1)
})

it('rejects a second review while preparation is still running', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
    acquireReviewSnapshot: ({ signal }) =>
      new Promise((_resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason)
          return
        }
        signal?.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        })
      }),
  })
  const {
    Keys,
    notifications,
    pressKey,
    runCommand,
    waitForTextToAppear,
    withOperationInBackground,
  } = harness

  await withOperationInBackground({
    operation: () => runCommand({ name: 'review' }),
    interaction: async () => {
      await waitForTextToAppear({ text: 'Preparing review...' })
      await runCommand({ name: 'review' })
      pressKey(Keys.escape)
    },
  })

  expect(notifications).toContainEqual({
    message: 'Review failed: Review setup is already open',
    level: 'error',
  })
})

it('aborts in-flight review preparation on session_shutdown and does not start the review', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
    acquireReviewSnapshot: ({ signal }) =>
      new Promise((_resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason)
          return
        }
        signal?.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        })
      }),
  })
  const {
    runCommand,
    runReviewSession,
    sessionShutdown,
    waitForTextToAppear,
    withOperationInBackground,
  } = harness

  await withOperationInBackground({
    operation: () => runCommand({ name: 'review' }),
    interaction: async () => {
      await waitForTextToAppear({ text: 'Preparing review...' })
      await sessionShutdown(fakeSessionShutdownEvent())
    },
  })

  expect(runReviewSession).not.toHaveBeenCalled()
})

it('keeps handling review events when a subscriber fails', async () => {
  await using harness = await setup({
    collectReviewParams: async () => reviewParams,
  })
  const {
    notifications,
    runCommand,
    sendMessage,
    statuses,
    waitForReviewToFinish,
  } = harness
  harness.ui.setStatus.mockImplementationOnce(() => {
    throw new Error('handler boom')
  })

  await runCommand({ name: 'review' })
  await waitForReviewToFinish()

  expect(notifications).toContainEqual({
    message: 'Review event handling failed: handler boom',
    level: 'error',
  })
  expect(sendMessage).toHaveBeenCalledTimes(1)
  expect(statuses.at(-1)).toEqual({ key: 'review', status: undefined })
})

it('runs /review via claude CLI in print mode when useClaudeCli is enabled for an anthropic model', async () => {
  const finding = fakeFinding({
    title: 'Fix off-by-one loop bound',
    code_location: {
      absolute_file_path: '/test/review-snapshot/src/pricing.ts',
      line_range: { start: 3, end: 5 },
    },
  })
  const output = fakeReviewOutput({ findings: [finding] })
  const model = fakeModel({ provider: 'anthropic', id: 'claude-sonnet-4-6' })
  await using harness = await setup({
    mode: () => 'print',
    modelRegistry: () => fakeModelRegistry({ models: [model] }),
    acquireReviewSnapshot: async () => ({
      cwd: '/test/review-snapshot',
      async [Symbol.asyncDispose]() {},
    }),
    runClaudeCli: async () => ({
      exitCode: 0,
      stdout: JSON.stringify([
        { type: 'system', subtype: 'init' },
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          structured_output: output,
        },
      ]),
      stderr: '',
    }),
  })
  const {
    configPath,
    createAgentSession,
    runClaudeCli,
    runCommand,
    sendMessage,
    writeFile,
  } = harness
  await writeFile(configPath, 'useClaudeCli: true\n')

  await runCommand({ name: 'review' })

  expect(createAgentSession).not.toHaveBeenCalled()
  expect(runClaudeCli).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      cwd: '/test/review-snapshot',
      args: expect.arrayContaining([
        '-p',
        '--model',
        'claude-sonnet-4-6',
        '--output-format',
        'json',
        '--tools',
        'Read,Grep,Glob,Bash',
      ]),
    })
  )
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      customType: 'review',
      display: true,
      content: expect.stringContaining(finding.title),
      details: {
        ...output,
        modelId: 'anthropic/claude-sonnet-4-6',
        findings: [
          {
            ...finding,
            code_location: {
              ...finding.code_location,
              absolute_file_path: join(harness.ctx.cwd, 'src/pricing.ts'),
            },
          },
        ],
      },
    }),
    { deliverAs: 'followUp' }
  )
})

it('falls back to the pi review session when claude CLI is not installed', async () => {
  const model = fakeModel({ provider: 'anthropic', id: 'claude-sonnet-4-6' })
  await using harness = await setup({
    mode: () => 'print',
    modelRegistry: () => fakeModelRegistry({ models: [model] }),
    runClaudeCli: async () => ({ notFound: true }),
  })
  const {
    configPath,
    createAgentSession,
    runClaudeCli,
    runCommand,
    sendMessage,
    writeFile,
  } = harness
  await writeFile(configPath, 'useClaudeCli: true\n')

  await runCommand({ name: 'review' })

  expect(runClaudeCli).toHaveBeenCalledTimes(1)
  expect(createAgentSession).toHaveBeenCalledTimes(1)
  expect(sendMessage).toHaveBeenCalledTimes(1)
})

it('notifies an error when claude CLI returns an error result', async () => {
  const model = fakeModel({ provider: 'anthropic', id: 'claude-sonnet-4-6' })
  await using harness = await setup({
    mode: () => 'print',
    modelRegistry: () => fakeModelRegistry({ models: [model] }),
    runClaudeCli: async () => ({
      exitCode: 1,
      stdout: JSON.stringify({
        type: 'result',
        is_error: true,
        result: 'rate limited',
      }),
      stderr: '',
    }),
  })
  const { configPath, notifications, runCommand, sendMessage, writeFile } =
    harness
  await writeFile(configPath, 'useClaudeCli: true\n')

  await runCommand({ name: 'review' })

  expect(notifications).toContainEqual({
    message: expect.stringContaining('rate limited'),
    level: 'error',
  })
  expect(sendMessage).not.toHaveBeenCalled()
})

it('notifies an error when claude CLI returns invalid JSON', async () => {
  const model = fakeModel({ provider: 'anthropic', id: 'claude-sonnet-4-6' })
  await using harness = await setup({
    mode: () => 'print',
    modelRegistry: () => fakeModelRegistry({ models: [model] }),
    runClaudeCli: async () => ({
      exitCode: 0,
      stdout: 'not json',
      stderr: '',
    }),
  })
  const { configPath, notifications, runCommand, sendMessage, writeFile } =
    harness
  await writeFile(configPath, 'useClaudeCli: true\n')

  await runCommand({ name: 'review' })

  expect(notifications).toContainEqual({
    message: expect.stringContaining('invalid JSON'),
    level: 'error',
  })
  expect(sendMessage).not.toHaveBeenCalled()
})

it('notifies an error when claude CLI returns invalid structured output', async () => {
  const model = fakeModel({ provider: 'anthropic', id: 'claude-sonnet-4-6' })
  await using harness = await setup({
    mode: () => 'print',
    modelRegistry: () => fakeModelRegistry({ models: [model] }),
    runClaudeCli: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({
        type: 'result',
        is_error: false,
        structured_output: { findings: 'invalid' },
      }),
      stderr: '',
    }),
  })
  const { configPath, notifications, runCommand, sendMessage, writeFile } =
    harness
  await writeFile(configPath, 'useClaudeCli: true\n')

  await runCommand({ name: 'review' })

  expect(notifications).toContainEqual({
    message: expect.stringContaining('no valid structured review output'),
    level: 'error',
  })
  expect(sendMessage).not.toHaveBeenCalled()
})
