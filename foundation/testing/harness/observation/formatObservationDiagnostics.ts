import { formatWithOptions } from 'node:util'
import type {
  MockObservation,
  ObservationContext,
} from './createObservationContext'

const inspectOptions = {
  depth: 2,
  maxArrayLength: 5,
  maxStringLength: 60,
  breakLength: Infinity,
}

// ponytail: inspect has no maxObjectLength; slice every value to the timeline budget instead
const MAX_VALUE_LENGTH = 12

function formatValue(value: unknown): string {
  if (typeof value === 'function') {
    return `[function ${value.name || 'anonymous'}]`
  }
  const formatted =
    value instanceof Error
      ? `${value.name}: ${value.message}`
      : formatWithOptions(inspectOptions, '%O', value)
  if (formatted.length <= MAX_VALUE_LENGTH) return formatted
  return formatted.slice(0, MAX_VALUE_LENGTH - 1) + '…'
}

function describeObservation(observation: MockObservation): string {
  const registration = observation.registration
  const labels = [...registration.labels]
  const label = labels[0] ?? registration.underlying.getMockName()
  const args = observation.args.map(formatValue).join(', ')
  switch (observation.kind) {
    case 'call':
      return `  #${observation.sequence} ${label} call #${observation.callId}(${args}) — pending`
    case 'result':
      return `  #${observation.sequence} ${label} call #${observation.callId}(${args}) → ${formatValue(observation.result)}`
    case 'error':
      return `  #${observation.sequence} ${label} call #${observation.callId}(${args}) → threw ${formatValue(observation.error)}`
  }
}

class ObservationDiagnosticsError extends Error {}

/**
 * @internal
 * Attaches the observation picture to AbortError-shaped cancellation
 * reasons; other errors pass through unchanged.
 */
export function attachObservationDiagnostics(params: {
  error: unknown
  context: ObservationContext
}): Error {
  const { error, context } = params
  if (!(error instanceof Error)) {
    return new Error(String(error), { cause: error })
  }
  if (
    error.name !== 'AbortError' ||
    error instanceof ObservationDiagnosticsError
  )
    return error
  const enriched = new ObservationDiagnosticsError(
    error.message + '\n\n' + describeObservationContext(context),
    { cause: error }
  )
  enriched.name = error.name
  return enriched
}

const MAX_TIMELINE_ITEMS = 5

/**
 * @internal
 * Renders the observation picture: pending waits first, then the most
 * recent observations.
 */
export function describeObservationContext(
  context: ObservationContext
): string {
  const lines: string[] = []

  lines.push('Pending waits:')
  const waits = [...context.waiters]
  if (waits.length === 0) {
    lines.push('  (none)')
  }
  for (const waiter of waits) {
    lines.push('  ' + waiter.describe())
  }

  const timeline = context.history.slice(-MAX_TIMELINE_ITEMS)
  const earlier = context.history.length - timeline.length
  lines.push(
    earlier > 0
      ? 'Observed timeline (last ' +
          timeline.length +
          ' of ' +
          context.history.length +
          '):'
      : 'Observed timeline:'
  )
  if (timeline.length === 0) {
    lines.push('  (no observations)')
  }
  for (const observation of timeline) {
    lines.push(describeObservation(observation))
  }

  return lines.join('\n')
}
