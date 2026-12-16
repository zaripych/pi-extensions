import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import {
  getClaudeSystemPrompt,
  getCorrectnessInstructionsContent,
  getPiSystemPrompt,
} from './defaults'

it('combines shared guidelines with runner-specific prompts for pi and claude', async () => {
  const [shared, pi, claude] = await Promise.all([
    readFile(new URL('./review-prompt-shared.md', import.meta.url), 'utf-8'),
    readFile(new URL('./review-prompt-pi.md', import.meta.url), 'utf-8'),
    readFile(new URL('./review-prompt-claude.md', import.meta.url), 'utf-8'),
  ])

  const [piPrompt, claudePrompt] = await Promise.all([
    getPiSystemPrompt(),
    getClaudeSystemPrompt(),
  ])

  expect(piPrompt).toContain(shared)
  expect(piPrompt).toContain(pi)
  expect(piPrompt).not.toContain(claude)

  expect(claudePrompt).toContain(shared)
  expect(claudePrompt).toContain(claude)
  expect(claudePrompt).not.toContain(pi)
})

it('loads the bundled correctness instructions', async () => {
  const expected = await readFile(
    new URL('./instructions/correctness.md', import.meta.url),
    'utf-8'
  )

  const content = await getCorrectnessInstructionsContent()

  expect(content).toBe(expected)
})
