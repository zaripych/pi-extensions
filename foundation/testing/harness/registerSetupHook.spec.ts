import { expect, it, vi, type Mock } from 'vitest'
import { combineHarnesses } from './combineHarnesses'
import { registerSetupHook } from './registerSetupHook'

it('applies generic hooks to harness results, object methods, and overrides', async () => {
  const visited = new Map<string, ReturnType<typeof vi.fn>>()
  const setup = combineHarnesses(
    (_userDeps: { userOverride: () => string }) => {
      registerSetupHook({
        visitMock: ({ key, mock }) => {
          visited.set(key, mock)
          return mock
        },
      })
      return {
        topLevel: vi.fn(() => 'top-level'),
        api: { method: vi.fn(() => 'method') },
      }
    },
    (userDeps: { topLevel: unknown }) => ({ fromSecond: userDeps.topLevel })
  )

  await using harness = await setup({ userOverride: vi.fn(() => 'override') })

  expect(harness.topLevel()).toBe('top-level')
  expect(harness.api.method()).toBe('method')
  expect(harness.fromSecond).toBe(harness.topLevel)
  expect(visited.has('topLevel')).toBe(true)
  expect(visited.has('api.method')).toBe(true)
  // overrides are visited even when the consuming factory never returns them
  expect(visited.get('userOverride')).toBeDefined()
  expect(visited.get('userOverride')?.mock.calls.length ?? 0).toBe(0)
})

it('visits spies installed on non-enumerable class instance methods', async () => {
  const visitedKeys: string[] = []
  const setup = combineHarnesses(() => {
    class Store {
      read(params: { id: string }): string {
        return params.id
      }
    }
    const store = new Store()
    vi.spyOn(store, 'read')
    registerSetupHook({
      visitMock: ({ key, mock }) => {
        visitedKeys.push(key)
        return mock
      },
    })
    return { store }
  })
  await using harness = await setup()

  const result = harness.store.read({ id: 'record-1' })

  expect(result).toBe('record-1')
  expect(visitedKeys).toContain('store.read')
})

it('runs hooks in registration order per mock', async () => {
  const order: string[] = []
  const setup = combineHarnesses(
    () => {
      registerSetupHook({
        visitMock: ({ key, mock }) => {
          order.push(`first:${key}`)
          return mock
        },
      })
      return {}
    },
    () => {
      registerSetupHook({
        visitMock: ({ key, mock }) => {
          order.push(`second:${key}`)
          return mock
        },
      })
      return { dep: vi.fn() }
    }
  )

  await using harness = await setup()

  expect(order).toEqual(['first:dep', 'second:dep'])
  expect(vi.isMockFunction(harness.dep)).toBe(true)
})

it('installs hook return values before consumers capture dependencies', async () => {
  const original = vi.fn(() => 'original')
  const replacement = vi.fn(() => 'replacement')
  const setup = combineHarnesses(
    () => {
      registerSetupHook({
        visitMock: ({ mock }) => (mock === original ? replacement : mock),
      })
      return { dep: original }
    },
    (userDeps: { dep: unknown }) => ({ captured: userDeps.dep })
  )

  await using harness = await setup()

  expect(harness.dep).toBe(replacement)
  expect(harness.captured).toBe(replacement)
  expect(harness.dep()).toBe('replacement')
})

it('registers hooks from a harness composed around a setup', async () => {
  const visitedKeys: string[] = []
  const base = combineHarnesses((_userDeps: { override: () => unknown }) => ({
    dep: vi.fn(),
  }))
  const setup = combineHarnesses(() => {
    registerSetupHook({
      visitMock: ({ key, mock }) => {
        visitedKeys.push(key)
        return mock
      },
    })
    return {}
  }, base)

  await using harness = await setup({ override: vi.fn() })

  expect(visitedKeys).toEqual(expect.arrayContaining(['dep', 'override']))
  expect(vi.isMockFunction(harness.dep)).toBe(true)
})

it('runtime-nested setups join the outer setup registry', async () => {
  const visitedKeys: string[] = []
  const inner = combineHarnesses(() => ({
    innerDep: vi.fn(() => 'inner'),
  }))
  const setup = combineHarnesses(
    () => {
      registerSetupHook({
        visitMock: ({ key, mock }) => {
          visitedKeys.push(key)
          return mock
        },
      })
      return {}
    },
    async () => ({ fromInner: await inner() })
  )

  await using harness = await setup()

  // the nested setup's mocks pass through the outer setup's hooks
  expect(visitedKeys).toContain('innerDep')
  expect(harness.fromInner.innerDep()).toBe('inner')
})

it('fires a hook once per mock identity when a mock is exposed under multiple keys', async () => {
  const shared = vi.fn(() => 'shared')
  const visitedKeys: string[] = []
  const setup = combineHarnesses(() => {
    registerSetupHook({
      visitMock: ({ key, mock }) => {
        visitedKeys.push(key)
        return mock
      },
    })
    return { first: shared, second: shared }
  })

  await using harness = await setup()

  expect(harness.first).toBe(harness.second)
  expect(harness.first()).toBe('shared')
  // keys do not participate in the firing decision — only value identity does
  expect(visitedKeys).toEqual(['first'])
})

it('applies a replacing hook once when a mock is exposed under multiple keys', async () => {
  const shared = vi.fn(() => 'shared')
  const visitMock = vi.fn(({ mock }: { mock: Mock }) => {
    const wrapped = vi.fn(() => mock())
    Reflect.set(wrapped, 'wraps', mock)
    return wrapped
  })
  const setup = combineHarnesses(() => {
    registerSetupHook({ visitMock })
    return { first: shared, second: shared }
  })

  await using harness = await setup()

  expect(visitMock).toHaveBeenCalledTimes(1)
  expect(harness.first).not.toBe(shared)
  expect(harness.first).toBe(harness.second)
  expect(harness.first()).toBe('shared')
})

it('keeps one stable replacement chain when multiple replacing hooks meet a mock under several keys', async () => {
  const shared = vi.fn(() => 'shared')
  const taggedWrapper = (tag: string, mock: Mock): Mock => {
    const wrapped = vi.fn(() => mock())
    Reflect.set(wrapped, 'tag', tag)
    Reflect.set(wrapped, 'wraps', mock)
    return wrapped
  }
  const setup = combineHarnesses(
    () => {
      registerSetupHook({
        visitMock: ({ mock }) => taggedWrapper('H1', mock),
      })
      return {}
    },
    () => {
      registerSetupHook({
        visitMock: ({ mock }) => taggedWrapper('H2', mock),
      })
      return { first: shared, second: shared, third: shared }
    }
  )

  await using harness = await setup()

  const wrapsOf = (mock: unknown): unknown =>
    typeof mock === 'function' ? Reflect.get(mock, 'wraps') : undefined
  const chainDepth = (mock: unknown): number =>
    wrapsOf(mock) === undefined ? 0 : 1 + chainDepth(wrapsOf(mock))
  const outerTagOf = (mock: unknown): string | undefined =>
    typeof mock === 'function' && Reflect.get(mock, 'tag') === 'H2'
      ? 'H2'
      : undefined

  expect(harness.first).toBe(harness.second)
  expect(harness.second).toBe(harness.third)
  // exactly one application per hook: H2(H1(M)), never H2(H1(H1(M))) or deeper
  expect(chainDepth(harness.first)).toBe(2)
  expect(outerTagOf(harness.first)).toBe('H2')
  expect(harness.first()).toBe('shared')
})

it('does not re-wrap a hook output re-exposed by a consumer factory', async () => {
  const original = vi.fn(() => 'original')
  const visitMock = vi.fn(({ mock }: { mock: Mock }) => vi.fn(() => mock()))
  const setup = combineHarnesses(
    () => {
      registerSetupHook({ visitMock })
      return { dep: original }
    },
    (userDeps: { dep: Mock }) => ({ captured: userDeps.dep })
  )

  await using harness = await setup()

  expect(visitMock).toHaveBeenCalledTimes(1)
  expect(harness.dep).not.toBe(original)
  expect(harness.dep).toBe(harness.captured)
})
