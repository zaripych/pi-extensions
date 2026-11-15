import { expectTypeOf } from 'expect-type'
import { expect, it } from 'vitest'
import { preserveCallSignature } from './preserveCallSignature'
import type { SimplifyDeps } from './types'

it('preserves generic signatures through SimplifyDeps when omitting static properties', () => {
  function read<T>(params: { value: T }): T {
    return params.value
  }
  read.defaultDeps = { log: (_message: string) => {} }
  const defaultDeps = { read: preserveCallSignature(read) }
  const deps: SimplifyDeps<typeof defaultDeps> = defaultDeps

  const numberResult = deps.read({ value: 123 })
  const stringResult = deps.read<string>({ value: 'value' })

  expectTypeOf(deps.read).not.toHaveProperty('defaultDeps')
  expectTypeOf(numberResult).toEqualTypeOf<number>()
  expectTypeOf(stringResult).toEqualTypeOf<string>()
  expect(deps.read).toBe(read)
  expect([numberResult, stringResult]).toEqual([123, 'value'])
})
