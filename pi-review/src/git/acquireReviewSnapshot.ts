import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import {
  access,
  cp,
  mkdir,
  readdir,
  realpath,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import { spawnToFile } from './spawnToFile'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const defaultDeps = { cp, spawnToFile, tmpdir }

async function applyPatch(params: {
  cwd: string
  filePath: string
  staged: boolean
  signal?: AbortSignal
}): Promise<void> {
  if ((await stat(params.filePath)).size === 0) return
  params.signal?.throwIfAborted()
  // Keep the lease until git apply exits, even when preparation is cancelled.
  await execFileAsync(
    'git',
    [
      'apply',
      ...(params.staged ? ['--index'] : []),
      '--binary',
      params.filePath,
    ],
    { cwd: params.cwd }
  )
  params.signal?.throwIfAborted()
}

function validateRelativePath(path: string): void {
  const normalized = normalize(path)
  if (
    path === '' ||
    path.includes('\0') ||
    isAbsolute(path) ||
    normalized === '..' ||
    normalized.startsWith(`..${sep}`)
  ) {
    throw new Error(
      `Git returned an unsafe untracked path: ${JSON.stringify(path)}`
    )
  }
}

async function copyUntrackedFiles(
  params: {
    sourceCwd: string
    snapshotCwd: string
    signal?: AbortSignal
  },
  deps: typeof defaultDeps
): Promise<void> {
  const { stdout } = await execFileAsync(
    'git',
    ['ls-files', '--others', '--exclude-standard', '-z'],
    {
      cwd: params.sourceCwd,
      maxBuffer: 50 * 1024 * 1024,
      signal: params.signal,
    }
  )
  const paths = stdout.split('\0').filter(Boolean)
  for (const path of paths) {
    params.signal?.throwIfAborted()
    validateRelativePath(path)
    const destination = join(params.snapshotCwd, path)
    await mkdir(dirname(destination), { recursive: true })
    await deps.cp(join(params.sourceCwd, path), destination, {
      recursive: true,
      preserveTimestamps: true,
    })
  }
}

async function overlayUncommittedChanges(
  params: {
    sourceCwd: string
    snapshotCwd: string
    slotPath: string
    signal?: AbortSignal
  },
  deps: typeof defaultDeps
): Promise<void> {
  const stagedPatch = join(params.slotPath, 'staged.patch')
  const unstagedPatch = join(params.slotPath, 'unstaged.patch')

  await deps.spawnToFile({
    command: 'git',
    args: ['diff', '--cached', '--binary', '--full-index', '--no-ext-diff'],
    cwd: params.sourceCwd,
    filePath: stagedPatch,
    signal: params.signal,
  })
  await applyPatch({
    cwd: params.snapshotCwd,
    filePath: stagedPatch,
    staged: true,
    signal: params.signal,
  })
  await deps.spawnToFile({
    command: 'git',
    args: ['diff', '--binary', '--full-index', '--no-ext-diff'],
    cwd: params.sourceCwd,
    filePath: unstagedPatch,
    signal: params.signal,
  })
  await applyPatch({
    cwd: params.snapshotCwd,
    filePath: unstagedPatch,
    staged: false,
    signal: params.signal,
  })
  await copyUntrackedFiles(
    {
      sourceCwd: params.sourceCwd,
      snapshotCwd: params.snapshotCwd,
      signal: params.signal,
    },
    deps
  )
}

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  )
}

async function tryAcquireLease(
  slotPath: string
): Promise<(() => Promise<void>) | undefined> {
  const leasePath = join(slotPath, 'lease')
  try {
    await writeFile(leasePath, '', { flag: 'wx' })
  } catch (error) {
    if (hasCode(error, 'EEXIST')) return undefined
    throw error
  }
  let released = false
  return async () => {
    if (released) return
    released = true
    await unlink(leasePath).catch((error: unknown) => {
      if (!hasCode(error, 'ENOENT')) throw error
    })
  }
}

async function acquireSlot(slotsPath: string): Promise<{
  slotPath: string
  release: () => Promise<void>
}> {
  await mkdir(slotsPath, { recursive: true })
  const entries = await readdir(slotsPath, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const slotPath = join(slotsPath, entry.name)
    const release = await tryAcquireLease(slotPath)
    if (release) return { slotPath, release }
  }

  const slotPath = join(slotsPath, randomUUID())
  await mkdir(slotPath)
  const release = await tryAcquireLease(slotPath)
  if (release === undefined) throw new Error('Fresh review slot was leased')
  return { slotPath, release }
}

async function getSlotsPath(params: {
  cwd: string
  tmpdir: () => string
  signal?: AbortSignal
}): Promise<string> {
  const { stdout } = await execFileAsync(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd: params.cwd, signal: params.signal }
  )
  const commonDirectory = await realpath(
    stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout
  )
  const namespace = createHash('sha256').update(commonDirectory).digest('hex')
  return join(params.tmpdir(), 'pi-review', namespace, 'slots')
}

async function resolveTargetSha(params: {
  cwd: string
  signal?: AbortSignal
}): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--verify', 'HEAD'],
      { cwd: params.cwd, signal: params.signal }
    )
    return stdout.trim()
  } catch (error) {
    try {
      await execFileAsync('git', ['symbolic-ref', 'HEAD'], {
        cwd: params.cwd,
        signal: params.signal,
      })
      return undefined
    } catch {
      throw error
    }
  }
}

async function prepareWorktree(params: {
  sourceCwd: string
  slotPath: string
  targetSha: string | undefined
  signal?: AbortSignal
}): Promise<string> {
  const cwd = join(params.slotPath, 'worktree')
  // Snapshot-mutating Git commands (reset, clean, worktree add/remove/prune)
  // finish even when cancelled: the signal is checked before and after instead
  // of being passed to Git, so a partial mutation never masquerades as
  // checkout corruption. Cancellation leaves a partial checkout, not a broken
  // repository; the next acquisition repairs it via reset/clean.
  if (params.targetSha === undefined) {
    params.signal?.throwIfAborted()
    await rm(cwd, { recursive: true, force: true })
    await mkdir(cwd, { recursive: true })
    await execFileAsync('git', ['init', '--quiet'], { cwd })
    params.signal?.throwIfAborted()
    return cwd
  }

  try {
    await access(join(cwd, '.git'))
    params.signal?.throwIfAborted()
    await execFileAsync('git', ['reset', '--hard', params.targetSha], { cwd })
    params.signal?.throwIfAborted()
    await execFileAsync('git', ['clean', '-ffd'], { cwd })
    params.signal?.throwIfAborted()
    return cwd
  } catch {
    // Cancellation must propagate, not fall into checkout repair.
    params.signal?.throwIfAborted()
    await execFileAsync('git', ['worktree', 'remove', '--force', cwd], {
      cwd: params.sourceCwd,
    }).catch(() => undefined)
    await rm(cwd, { recursive: true, force: true })
    await execFileAsync('git', ['worktree', 'prune'], {
      cwd: params.sourceCwd,
    })
    params.signal?.throwIfAborted()
    await execFileAsync(
      'git',
      ['worktree', 'add', '--detach', cwd, params.targetSha],
      { cwd: params.sourceCwd }
    )
    params.signal?.throwIfAborted()
    return cwd
  }
}

export async function acquireReviewSnapshot(
  params: { cwd: string; signal?: AbortSignal },
  deps = defaultDeps
) {
  params.signal?.throwIfAborted()
  const targetSha = await resolveTargetSha(params)
  const slotsPath = await getSlotsPath({
    cwd: params.cwd,
    tmpdir: deps.tmpdir,
    signal: params.signal,
  })
  const { slotPath, release } = await acquireSlot(slotsPath)

  try {
    params.signal?.throwIfAborted()
    const cwd = await prepareWorktree({
      sourceCwd: params.cwd,
      slotPath,
      targetSha,
      signal: params.signal,
    })
    await overlayUncommittedChanges(
      {
        sourceCwd: params.cwd,
        snapshotCwd: cwd,
        slotPath,
        signal: params.signal,
      },
      deps
    )
    params.signal?.throwIfAborted()
    return {
      cwd: await realpath(cwd),
      [Symbol.asyncDispose]: release,
    }
  } catch (error) {
    await release()
    throw error
  }
}

acquireReviewSnapshot.defaultDeps = defaultDeps
