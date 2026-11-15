import { expect, it, vi } from 'vitest'
import { createObservationContext } from './createObservationContext'
import { describeObservationContext } from './formatObservationDiagnostics'
import { addMockLabel, observeMock } from './observeMock'
import { waitForMock } from './waitForMock'

it('uses the mock name in the observation timeline', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn((id: string) => id).mockName('fetchUser'), {
    context,
  })

  proxy('user-1')

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #1 fetchUser call #1('user-1') — pending
      #2 fetchUser call #1('user-1') → 'user-1'"
  `)
})

it('uses the first registration label over the mock name', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  addMockLabel(proxy, 'userRepository')
  addMockLabel(proxy, 'primary')

  proxy()

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #1 userRepository call #1() — pending
      #2 userRepository call #1() → undefined"
  `)
})

it('lists two pending waits alongside the timeline', async () => {
  await using context = createObservationContext({
    waitForMocksTimeoutMs: () => 1,
  })
  const fetchUser = observeMock(
    vi.fn((id: string) => id).mockName('fetchUser'),
    { context }
  )
  addMockLabel(fetchUser, 'fetchUser')
  const saveOrder = observeMock(vi.fn(), { context })

  const waits = [
    waitForMock({
      context,
      mock: fetchUser,
      call: () => false,
    }).catch(() => undefined),
    waitForMock({
      context,
      mock: saveOrder,
      result: () => false,
    }).catch(() => undefined),
  ]

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      waiting for call to fetchUser
      waiting for result of a mock
    Observed timeline:
      (no observations)"
  `)

  await Promise.all(waits)
})

it('formats class instance arguments without dumping their internals', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  class Engine {
    readonly parts: string[] = []

    constructor() {
      for (let i = 0; i < 100; i += 1) this.parts.push(`part-${i}`)
    }
  }

  proxy(new Engine())

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #1 vi.fn() call #1(Engine { pa…) — pending
      #2 vi.fn() call #1(Engine { pa…) → undefined"
  `)
})

it('formats mock function arguments without exploding on their internals', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const callback = vi.fn((value: string) => value)
  callback('earlier call')
  proxy(callback)

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #1 vi.fn() call #1([function Mock]) — pending
      #2 vi.fn() call #1([function Mock]) → undefined"
  `)
})

it('truncates a big string argument in the observation timeline', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  proxy('ab'.repeat(300))

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #1 vi.fn() call #1('ababababab…) — pending
      #2 vi.fn() call #1('ababababab…) → undefined"
  `)
})

it('keeps big object arguments bounded in the observation timeline', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const wide: Record<string, number> = {}
  for (let i = 0; i < 500; i += 1) wide[`key${i}`] = i
  let deep: Record<string, unknown> = { leaf: wide }
  for (let i = 0; i < 10; i += 1) deep = { nested: deep }
  proxy(deep)
  proxy(wide)

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #1 vi.fn() call #1({ nested: {…) — pending
      #2 vi.fn() call #1({ nested: {…) → undefined
      #3 vi.fn() call #2({ key0: 0, …) — pending
      #4 vi.fn() call #2({ key0: 0, …) → undefined"
  `)
})

it('handles circular references in arguments without recursion errors', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const node: Record<string, unknown> = { name: 'root' }
  node.self = node
  node.children = [node, node]
  proxy(node)

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #1 vi.fn() call #1(<ref *1> { …) — pending
      #2 vi.fn() call #1(<ref *1> { …) → undefined"
  `)
})

it('formats a thrown error and a large result without stacks or dumps', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(() => 'x'.repeat(2000)),
    { context }
  )
  const failing = observeMock(
    vi.fn(() => {
      throw new Error('boom')
    }),
    { context }
  )

  proxy()
  expect(() => failing()).toThrow('boom')

  expect(describeObservationContext(context)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #1 vi.fn() call #1() — pending
      #2 vi.fn() call #1() → 'xxxxxxxxxx…
      #3 vi.fn() call #2() — pending
      #4 vi.fn() call #2() → threw Error: boom"
  `)
})
