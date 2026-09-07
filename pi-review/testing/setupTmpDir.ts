import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { faker } from '@faker-js/faker'

export async function setupTmpDir() {
  const dir = await mkdtemp(join(tmpdir(), 'pi-test-'))

  return {
    tmpdir: () => dir,
    createTempFile: async (
      params: ({ content: string } | { randomTextLength: number }) & {
        fileName?: string
      }
    ): Promise<{ filePath: string }> => {
      const content =
        'content' in params
          ? params.content
          : faker.lorem
              .paragraphs({ min: 1, max: 5 })
              .slice(0, params.randomTextLength)
      const filePath = join(
        dir,
        params.fileName ?? `${randomBytes(8).toString('hex')}.txt`
      )
      const directory = dirname(filePath)
      await mkdir(directory, { recursive: true })
      await writeFile(filePath, content)
      return { filePath }
    },
    [Symbol.asyncDispose]: async () => {
      await rm(dir, { recursive: true, force: true })
    },
  }
}
