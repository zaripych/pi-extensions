import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const defaultDeps = { spawn }

export async function spawnToFile(
  params: {
    command: string
    args: string[]
    cwd?: string
    filePath?: string
    signal?: AbortSignal
  },
  deps = defaultDeps
): Promise<string> {
  const filePath =
    params.filePath ??
    join(tmpdir(), `pi-review-${randomBytes(8).toString('hex')}.txt`)

  await using handle = await open(filePath, 'w')
  return await new Promise<string>((resolve, reject) => {
    const child = deps.spawn(params.command, params.args, {
      stdio: ['ignore', handle.fd, 'pipe'],
      cwd: params.cwd,
      signal: params.signal,
    })

    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })

    let spawnError: unknown
    child.on('error', (error) => {
      if (
        child.pid !== undefined &&
        child.exitCode === null &&
        child.signalCode === null
      ) {
        spawnError = error
        return
      }
      reject(error)
    })
    child.on('close', (code) => {
      if (spawnError !== undefined) {
        reject(spawnError)
        return
      }
      if (code !== 0) {
        reject(
          new Error(
            `Command failed: ${params.command} ${params.args.join(' ')}\n${stderr}`.trim()
          )
        )
      } else {
        resolve(filePath)
      }
    })
  })
}

spawnToFile.defaultDeps = defaultDeps
