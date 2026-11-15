import { expect, it, vi } from 'vitest'
import { combineHarnesses } from '../combineHarnesses'
import { configureHarnesses } from '../configureHarnesses'
import { getObservationContext } from './getObservationContext'
import { readProxyMarker } from './observeMock'
import { setupMockObservation } from './setupMockObservation'

it('automatically observes mocks from composed harnesses', async () => {
  const setup = combineHarnesses(setupMockObservation, () => ({
    mock: vi.fn((value: string) => value),
  }))
  await using harness = await setup()
  const { mock, waitForMock } = harness
  const context = getObservationContext(harness)
  const marker = readProxyMarker(mock)

  mock('observed')
  const matched = await waitForMock({
    mock,
    result: ({ result }) => result,
  })

  expect(matched).toBe('observed')
  expect(context).toBeDefined()
  expect(marker?.context).toBe(context)
  expect(marker?.registration.labels).toContain('mock')
})

it('observes test-created mocks through the bound observeMock', async () => {
  await using harness = await setupMockObservation()
  const context = getObservationContext(harness)

  const mock = harness.observeMock(vi.fn())

  expect(context).toBeDefined()
  expect(readProxyMarker(mock)?.context).toBe(context)
})

it('runtime-nested setups share the observation context', async () => {
  const inner = configureHarnesses(setupMockObservation, (userDeps) => ({
    innerMock: userDeps.observeMock(vi.fn(() => 'inner')),
  }))
  const outer = configureHarnesses(setupMockObservation, async () => ({
    fromInner: await inner(),
  }))

  await using harness = await outer()

  expect(getObservationContext(harness.fromInner)).toBe(
    getObservationContext(harness)
  )
  expect(harness.fromInner.innerMock()).toBe('inner')
})

it('isolates separate setup calls into separate contexts', async () => {
  await using firstSetup = await setupMockObservation()
  await using secondSetup = await setupMockObservation()

  const firstContext = getObservationContext(firstSetup)
  const secondContext = getObservationContext(secondSetup)

  expect(firstContext).toBeDefined()
  expect(secondContext).toBeDefined()
  expect(firstContext).not.toBe(secondContext)
})
