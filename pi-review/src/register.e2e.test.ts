import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import dedent from 'dedent'
import { combineHarnesses } from 'foundation/testing/harness/combineHarnesses'
import { fakeModel, fakeModelRegistry } from 'shared/testing/pi/fakes'
import { describe, expect, it } from 'vitest'
import { setupGitRepo } from '../testing/setupGitRepo'
import { createReviewCommand } from './createReviewCommand'
import { setupRegisterReviewCommand } from './register.harness'
import { runClaudeReviewSession } from './session/runClaudeReviewSession'

const setup = combineHarnesses(setupRegisterReviewCommand)

describe.skipIf(!process.env.E2E)('review command with claude CLI', () => {
  it('runs /review via claude -p on a toy project and delivers structured findings', async () => {
    await using repo = await setupGitRepo()
    const dir = repo.repoDir()
    await mkdir(join(dir, 'src'), { recursive: true })
    const filePath = join(dir, 'src', 'pricing.ts')
    await writeFile(
      filePath,
      `${dedent`
        export function sumPrices(prices: number[]): number {
          return prices.reduce((acc, price) => acc + price, 0)
        }
      `}\n`
    )
    await repo.git('add', 'src/pricing.ts')
    await repo.git('commit', '-m', 'feat: add sumPrices')

    await writeFile(
      filePath,
      `${dedent`
        export function sumPrices(prices: number[]): number {
          let total = 0
          for (let i = 0; i <= prices.length; i++) {
            total += prices[i]
          }
          return total
        }
      `}\n`
    )

    const model = fakeModel({
      provider: 'anthropic',
      id: 'claude-sonnet-4-6',
    })
    await using harness = await setup({
      mode: () => 'print',
      modelRegistry: () => fakeModelRegistry({ models: [model] }),
      ctx: { cwd: dir },
      acquireReviewSnapshot:
        createReviewCommand.defaultDeps.acquireReviewSnapshot,
      runClaudeCli: runClaudeReviewSession.defaultDeps.runClaudeCli,
    })
    const {
      configPath,
      createAgentSession,
      notifications,
      runCommand,
      sendMessage,
    } = harness
    await harness.writeFile(configPath, 'useClaudeCli: true\n')

    await runCommand({ name: 'review' })

    expect(createAgentSession).not.toHaveBeenCalled()
    expect(notifications).not.toContainEqual(
      expect.objectContaining({ level: 'error' })
    )
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        customType: 'review',
        display: true,
        content: expect.stringContaining('pricing.ts'),
        details: expect.objectContaining({
          modelId: 'anthropic/claude-sonnet-4-6',
          findings: expect.arrayContaining([
            expect.objectContaining({
              code_location: expect.objectContaining({
                absolute_file_path: join(dir, 'src/pricing.ts'),
              }),
            }),
          ]),
        }),
      }),
      { deliverAs: 'followUp' }
    )
  }, 180_000)
})
