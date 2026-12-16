import { execFile } from 'node:child_process'
import { format } from 'node:util'
import { Value } from 'typebox/value'
import { z } from 'zod'
import { getClaudeSystemPrompt } from '../config/defaults'
import type { ReviewConfig } from '../config/validateConfig'
import { filterFindings } from '../output/filterFindings'
import {
  type ReviewOutput,
  reviewOutputSchema,
} from '../output/reviewOutputSchema'

type ClaudeReviewSessionParams = {
  config: Pick<ReviewConfig, 'tools' | 'thresholds'>
  cwd: string
  claudeModelId: string
  taskPrompt: string
  includeAgentsMd?: boolean
  signal?: AbortSignal
}

type ClaudeReviewSessionResult =
  | { output: ReviewOutput }
  | { error: string }
  | { cancelled: true }
  | { notFound: true }

type ClaudeCliRunResult =
  | { exitCode: number | null; stdout: string; stderr: string }
  | { notFound: true }
  | { cancelled: true }

const PI_TO_CLAUDE_TOOL: Record<string, string> = {
  read: 'Read',
  grep: 'Grep',
  find: 'Glob',
  ls: 'Glob',
  bash: 'Bash',
  edit: 'Edit',
  write: 'Write',
}

// ponytail: known limitation — prefix wildcards still allow mutating flags
// (e.g. `git branch -D/-f/-m`, `git diff/log --output=...`), and the worktree
// snapshot shares refs with the user's repo. Out of scope for now; tighten via
// `--disallowedTools` or a read-only git wrapper if untrusted repos need hard isolation.
const READ_ONLY_GIT_ALLOWED_TOOLS = [
  'Bash(git status)',
  'Bash(git status *)',
  'Bash(git diff)',
  'Bash(git diff *)',
  'Bash(git show *)',
  'Bash(git log)',
  'Bash(git log *)',
  'Bash(git branch)',
  'Bash(git branch *)',
  'Bash(git merge-base *)',
  'Bash(git rev-parse *)',
]

const claudeCliEventSchema = z.object({
  type: z.string().optional(),
})

const claudeCliEnvelopeSchema = z.looseObject({
  is_error: z.boolean().optional(),
  subtype: z.string().optional(),
  result: z.string().optional(),
  errors: z.array(z.string()).optional(),
  structured_output: z.unknown().optional(),
})

function mapPiToolsForClaude(piTools: string[]): {
  tools: string[]
  allowedTools: string[]
} {
  const mapped = [
    ...new Set(piTools.flatMap((tool) => PI_TO_CLAUDE_TOOL[tool] ?? [])),
  ]
  const hasBash = mapped.includes('Bash')
  return {
    tools: hasBash ? mapped : [...mapped, 'Bash'],
    allowedTools: hasBash
      ? mapped
      : [...mapped, ...READ_ONLY_GIT_ALLOWED_TOOLS],
  }
}

function runClaudeCli(params: {
  args: string[]
  cwd: string
  stdin: string
  signal?: AbortSignal
}): Promise<ClaudeCliRunResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'claude',
      params.args,
      {
        cwd: params.cwd,
        signal: params.signal,
        maxBuffer: 50 * 1024 * 1024,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ exitCode: 0, stdout, stderr })
          return
        }
        if (error.code === 'ENOENT') {
          resolve({ notFound: true })
          return
        }
        if (params.signal?.aborted || error.name === 'AbortError') {
          resolve({ cancelled: true })
          return
        }
        if (typeof error.code === 'number') {
          resolve({ exitCode: error.code, stdout, stderr })
          return
        }
        if (stdout.length > 0 || stderr.length > 0) {
          resolve({ exitCode: null, stdout, stderr })
          return
        }
        reject(error)
      }
    )

    child.stdin?.on('error', () => undefined)
    child.stdin?.end(params.stdin)
  })
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function extractClaudeReviewResult(params: {
  exitCode: number | null
  stdout: string
  stderr: string
  thresholds: { minConfidence: number }
}): { output: ReviewOutput } | { error: string } {
  const parsedStdout = parseJson(params.stdout.trim())
  const envelopeCandidate = Array.isArray(parsedStdout)
    ? parsedStdout.findLast((item) => {
        const parsed = claudeCliEventSchema.safeParse(item)
        return parsed.success && parsed.data.type === 'result'
      })
    : parsedStdout
  const envelopeResult = claudeCliEnvelopeSchema.safeParse(envelopeCandidate)

  if (envelopeResult.success) {
    const envelope = envelopeResult.data
    if (envelope.is_error || params.exitCode !== 0) {
      const summary =
        envelope.result?.trim() ||
        envelope.errors?.join('\n').trim() ||
        params.stderr.trim() ||
        envelope.subtype ||
        `Claude CLI exited with code ${String(params.exitCode)}`
      return {
        error: format('%s\n%O', summary, {
          exitCode: params.exitCode,
          stderr: params.stderr,
          envelope,
        }),
      }
    }

    const candidate = envelope.structured_output

    if (Value.Check(reviewOutputSchema, candidate)) {
      return {
        output: filterFindings({
          output: candidate,
          thresholds: params.thresholds,
        }),
      }
    }

    return {
      error: format(
        '%s\n%O',
        'Claude CLI produced no valid structured review output.',
        {
          exitCode: params.exitCode,
          stderr: params.stderr,
          envelope,
          schemaErrors: [...Value.Errors(reviewOutputSchema, candidate)],
        }
      ),
    }
  }

  return {
    error: format(
      '%s\n%O',
      params.exitCode !== 0
        ? `Claude CLI exited with code ${String(params.exitCode)}`
        : 'Claude CLI produced invalid JSON output.',
      {
        exitCode: params.exitCode,
        stderr: params.stderr,
        stdout: params.stdout,
      }
    ),
  }
}

const defaultDeps = {
  runClaudeCli,
}

export async function runClaudeReviewSession(
  params: ClaudeReviewSessionParams,
  deps = defaultDeps
): Promise<ClaudeReviewSessionResult> {
  if (params.signal?.aborted) {
    return { cancelled: true }
  }

  const claudeSystemPromptContent = await getClaudeSystemPrompt()
  const { tools, allowedTools } = mapPiToolsForClaude(params.config.tools)
  const args = [
    '-p',
    '--model',
    params.claudeModelId,
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(reviewOutputSchema),
    '--tools',
    tools.join(','),
    '--allowedTools',
    allowedTools.join(','),
    '--permission-mode',
    'dontAsk',
    '--no-session-persistence',
    '--system-prompt',
    claudeSystemPromptContent,
    ...(params.includeAgentsMd
      ? ['--strict-mcp-config', '--disable-slash-commands']
      : ['--safe-mode']),
  ]

  const cliResult = await deps.runClaudeCli({
    args,
    cwd: params.cwd,
    stdin: params.taskPrompt,
    signal: params.signal,
  })

  if ('cancelled' in cliResult || 'notFound' in cliResult) {
    return cliResult
  }

  return extractClaudeReviewResult({
    ...cliResult,
    thresholds: params.config.thresholds,
  })
}

runClaudeReviewSession.defaultDeps = defaultDeps
