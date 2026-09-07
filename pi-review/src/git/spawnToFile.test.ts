import { readFile, realpath, watch } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { combineHarnesses } from 'foundation/testing/harness/combineHarnesses'
import { expect, it } from 'vitest'
import { setupTmpDir } from '../../testing/setupTmpDir'
import { setupSpawnToFile } from './spawnToFile.harness'

const setup = combineHarnesses(setupTmpDir, setupSpawnToFile)

it('writes stdout to a temp file in the specified cwd', async () => {
  await using harness = await setup()

  const filePath = await harness.spawnToFile({
    command: 'pwd',
    args: [],
    cwd: tmpdir(),
  })

  expect((await readFile(filePath, 'utf-8')).trim()).toBe(
    await realpath(tmpdir())
  )
})

it('rejects with stderr when command fails', async () => {
  await using harness = await setup()

  await expect(
    harness.spawnToFile({
      command: 'sh',
      args: ['-c', 'echo boom >&2; exit 1'],
    })
  ).rejects.toThrow('boom')
})

it('waits for the child process to exit before rejecting on abort', async () => {
  const controller = new AbortController()
  await using harness = await setup()
  const filePath = join(harness.tmpdir(), 'out.txt')
  const readyPath = join(harness.tmpdir(), 'ready')

  const watcher = watch(harness.tmpdir(), {
    signal: AbortSignal.timeout(1_000),
  })
  const running = harness.spawnToFile({
    command: 'sh',
    args: [
      '-c',
      `trap 'kill $pid 2>/dev/null; sleep 0.05; echo after-term; exit 0' TERM; : > "${readyPath}"; sleep 10 & pid=$!; wait`,
    ],
    filePath,
    signal: controller.signal,
  })
  for await (const { filename } of watcher) {
    if (filename === 'ready') break
  }
  controller.abort()
  const abortError = await running.catch((error: unknown) => error)
  const content = await readFile(filePath, 'utf-8')

  expect(abortError).toMatchObject({ name: 'AbortError' })
  expect(content).toContain('after-term')
})
