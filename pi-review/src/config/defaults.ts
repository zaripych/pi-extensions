import { readFile } from 'node:fs/promises'

const sharedPromptUrl = new URL('./review-prompt-shared.md', import.meta.url)
const piPromptUrl = new URL('./review-prompt-pi.md', import.meta.url)
const claudePromptUrl = new URL('./review-prompt-claude.md', import.meta.url)
const correctnessInstructionsUrl = new URL(
  './instructions/correctness.md',
  import.meta.url
)

async function combineSystemPrompt(runnerPromptUrl: URL): Promise<string> {
  const [shared, runner] = await Promise.all([
    readFile(sharedPromptUrl, 'utf-8'),
    readFile(runnerPromptUrl, 'utf-8'),
  ])
  return `${shared.trimEnd()}\n\n${runner.trimStart()}`
}

export function getPiSystemPrompt(): Promise<string> {
  return combineSystemPrompt(piPromptUrl)
}

export function getClaudeSystemPrompt(): Promise<string> {
  return combineSystemPrompt(claudePromptUrl)
}

export async function getCorrectnessInstructionsContent(): Promise<string> {
  return readFile(correctnessInstructionsUrl, 'utf-8')
}
