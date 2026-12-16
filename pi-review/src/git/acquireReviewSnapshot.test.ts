import {
  mkdir,
  readFile,
  readdir,
  realpath,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { combineHarnesses } from 'foundation/testing/harness/combineHarnesses'
import { expect, it } from 'vitest'
import { setupGitRepo } from '../../testing/setupGitRepo'
import { setupAcquireReviewSnapshot } from './acquireReviewSnapshot.harness'

const setup = combineHarnesses(setupGitRepo, setupAcquireReviewSnapshot)

it('reuses the slot and copies every untracked file after an aborted acquisition', async () => {
  const controller = new AbortController()
  await using harness = await setup()
  await harness.commitFile({ fileName: 'tracked.ts' })
  const untrackedFiles: [string, string][] = [
    ['file-000.txt', 'content 0'],
    ['file-001.txt', 'content 1'],
  ]
  for (const [fileName, content] of untrackedFiles) {
    await writeFile(join(harness.repoDir(), fileName), content)
  }

  const initial = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })
  const slotCwd = initial.cwd
  await initial[Symbol.asyncDispose]()
  const realCp = harness.cp.getMockImplementation()
  if (realCp === undefined) throw new Error('expected default cp mock')
  harness.cp.mockImplementationOnce((...args) => {
    controller.abort()
    return realCp(...args)
  })
  const abortError = await harness
    .acquireReviewSnapshot({
      cwd: harness.repoDir(),
      signal: controller.signal,
    })
    .catch((error: unknown) => error)
  await using snapshot = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })

  expect(abortError).toMatchObject({ name: 'AbortError' })
  expect(snapshot.cwd).toBe(slotCwd)
  for (const [fileName, content] of untrackedFiles) {
    expect(await readFile(join(snapshot.cwd, fileName), 'utf8')).toBe(content)
  }
})

it('isolates committed files from later changes in the source repository', async () => {
  await using harness = await setup()
  await harness.commitFile({ fileName: 'reviewed.ts' })
  const sourcePath = join(harness.repoDir(), 'reviewed.ts')
  const committedContent = await readFile(sourcePath, 'utf8')

  await using snapshot = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })
  await writeFile(sourcePath, 'changed after review started')

  expect(snapshot.cwd).not.toBe(harness.repoDir())
  expect(await readFile(join(snapshot.cwd, 'reviewed.ts'), 'utf8')).toBe(
    committedContent
  )
})

it('reuses a released snapshot directory with the latest source state', async () => {
  await using harness = await setup()
  await harness.commitFile({ fileName: 'reviewed.ts' })

  const first = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })
  const firstCwd = first.cwd
  await first[Symbol.asyncDispose]()

  await writeFile(
    join(harness.repoDir(), 'reviewed.ts'),
    'latest staged content'
  )
  await harness.git('add', 'reviewed.ts')
  await using second = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })

  expect(second.cwd).toBe(firstCwd)
  expect(await readFile(join(second.cwd, 'reviewed.ts'), 'utf8')).toBe(
    'latest staged content'
  )
})

it('sanitizes reusable files without deleting ignored caches', async () => {
  await using harness = await setup()
  await writeFile(join(harness.repoDir(), '.gitignore'), 'cache/\n')
  await harness.git('add', '.gitignore')
  await harness.git('commit', '-m', 'ignore cache')

  const first = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })
  await writeFile(join(first.cwd, 'leftover.txt'), 'remove me')
  await mkdir(join(first.cwd, 'cache'))
  await writeFile(join(first.cwd, 'cache', 'value.txt'), 'keep me')
  await first[Symbol.asyncDispose]()

  await using second = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })

  expect(await readdir(second.cwd)).not.toContain('leftover.txt')
  expect(await readFile(join(second.cwd, 'cache', 'value.txt'), 'utf8')).toBe(
    'keep me'
  )
})

it('leases separate snapshot directories to concurrent reviews', async () => {
  await using harness = await setup()
  await harness.commitFile({ fileName: 'reviewed.ts' })

  await using first = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })
  await using second = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })

  expect(second.cwd).not.toBe(first.cwd)
})

it('preserves staged and unstaged binary content', async () => {
  await using harness = await setup()
  await harness.commitFile({ fileName: 'binary.dat' })
  await writeFile(join(harness.repoDir(), 'binary.dat'), Buffer.from([0, 1, 2]))
  await harness.git('add', 'binary.dat')
  await writeFile(join(harness.repoDir(), 'binary.dat'), Buffer.from([0, 3, 4]))

  await using snapshot = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })

  expect(await harness.git('-C', snapshot.cwd, 'show', ':binary.dat')).toBe(
    Buffer.from([0, 1, 2]).toString()
  )
  expect(await readFile(join(snapshot.cwd, 'binary.dat'))).toEqual(
    Buffer.from([0, 3, 4])
  )
})

it('copies staged, unstaged, and untracked files when HEAD is unborn', async () => {
  await using harness = await setup()
  await writeFile(join(harness.repoDir(), 'staged.ts'), 'staged content')
  await harness.git('add', 'staged.ts')
  await writeFile(join(harness.repoDir(), 'staged.ts'), 'unstaged content')
  await writeFile(join(harness.repoDir(), 'untracked.ts'), 'untracked content')

  await using snapshot = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })
  const status = await harness.git('-C', snapshot.cwd, 'status', '--short')

  expect(status.trim().split('\n')).toEqual(['AM staged.ts', '?? untracked.ts'])
  expect(await readFile(join(snapshot.cwd, 'staged.ts'), 'utf8')).toBe(
    'unstaged content'
  )
  expect(await readFile(join(snapshot.cwd, 'untracked.ts'), 'utf8')).toBe(
    'untracked content'
  )
})

it('preserves staged, unstaged, and untracked files', async () => {
  await using harness = await setup()
  await harness.commitFile({ fileName: 'staged.ts' })
  await harness.commitFile({ fileName: 'unstaged.ts' })
  await writeFile(join(harness.repoDir(), 'staged.ts'), 'staged content')
  await harness.git('add', 'staged.ts')
  await writeFile(join(harness.repoDir(), 'unstaged.ts'), 'unstaged content')
  await writeFile(join(harness.repoDir(), 'untracked.ts'), 'untracked content')

  await using snapshot = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })
  const snapshotGit = async (...args: string[]) =>
    (await harness.git('-C', snapshot.cwd, ...args))
      .trim()
      .split('\n')
      .filter(Boolean)

  expect(await snapshotGit('diff', '--cached', '--name-only')).toEqual([
    'staged.ts',
  ])
  expect(await snapshotGit('diff', '--name-only')).toEqual(['unstaged.ts'])
  expect(
    await snapshotGit('ls-files', '--others', '--exclude-standard')
  ).toEqual(['untracked.ts'])
})

it('returns a canonical realpath cwd even when tmpdir is a symlink', async () => {
  await using harness = await setup()
  await harness.commitFile({ fileName: 'tracked.ts' })
  const targetDir = join(harness.tmpdir(), 'real-tmp')
  const symlinkDir = join(harness.tmpdir(), 'link-tmp')
  await mkdir(targetDir)
  await symlink(targetDir, symlinkDir)
  harness.tmpdir.mockReturnValue(symlinkDir)

  await using snapshot = await harness.acquireReviewSnapshot({
    cwd: harness.repoDir(),
  })

  expect(snapshot.cwd).toBe(await realpath(snapshot.cwd))
})
