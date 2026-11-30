import { formatWithOptions } from 'node:util'
import type {
  MockObservation,
  MockObservationKind,
  ObservationContext,
  ObservationWaiter,
} from './createObservationContext'
import { getMockDisplayName } from './observeMock'

const inspectOptions = {
  depth: 2,
  maxArrayLength: 5,
  maxStringLength: 60,
  breakLength: Infinity,
}

// ponytail: inspect has no maxObjectLength; slice every value to the timeline budget instead
const MAX_VALUE_LENGTH = 25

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

function describeObservation(entry: {
  observation: MockObservation
  displayName: string
  totalCalls: number
}) {
  const { observation, displayName, totalCalls } = entry
  const args = observation.args.map(formatValue).join(', ')
  const call = `${displayName} call [${observation.callOrdinal}/${totalCalls}]`
  switch (observation.kind) {
    case 'call':
      return `  #${observation.eventId} ${call}(${args}) — pending`
    case 'result':
      return `  #${observation.eventId} ${call}(${args}) → ${formatValue(observation.result)}`
    case 'error':
      return `  #${observation.eventId} ${call}(${args}) → threw ${formatValue(observation.error)}`
  }
}

class ObservationDiagnosticsError extends Error {}

/**
 * @internal
 * Attaches the observation picture to AbortError-shaped cancellation
 * reasons; other errors pass through unchanged.
 */
export async function attachObservationDiagnostics(params: {
  error: unknown
  context: ObservationContext
}) {
  const { context } = params
  let error: Error | undefined
  if (params.error instanceof Error) {
    error = params.error
  } else {
    error = new Error(String(params.error), {
      ...(params.error
        ? {
            cause: params.error,
          }
        : undefined),
    })
  }
  if (
    error instanceof ObservationDiagnosticsError ||
    error.name !== 'AbortError'
  )
    return error
  const snapshot = createObservationSnapshot(context)
  const enriched = new ObservationDiagnosticsError(
    error.message + '\n\n' + (await describeObservationContext(snapshot)),
    { cause: error }
  )
  enriched.name = error.name
  return enriched
}

const MAX_TIMELINE_ITEMS = 5

export const selectorPhrases: Record<MockObservationKind, string> = {
  call: 'call to',
  result: 'result of',
  error: 'error from',
}

/**
 * @internal
 * Captures the picture of pending waits and the recent observation timeline.
 */
export function createObservationSnapshot(context: ObservationContext): {
  waiters: ObservationWaiter[]
  timeline: {
    observation: MockObservation
    displayName: string
    totalCalls: number
  }[]
  historyLength: number
} {
  return {
    waiters: [...context.waiters],
    // ponytail: capture which events to show, not a copy of their values.
    // Diagnostics can show mutable arguments, results, and errors as of rendering.
    timeline: context.history.slice(-MAX_TIMELINE_ITEMS).map((observation) => ({
      observation,
      displayName: getMockDisplayName(observation.registration),
      totalCalls: observation.registration.numberOfCalls,
    })),
    historyLength: context.history.length,
  }
}

async function describeWaiter(
  waiter: ReturnType<typeof createObservationSnapshot>['waiters'][number]
) {
  const { waitingFor } = waiter
  const header = `waiting for ${selectorPhrases[waitingFor.selectorKind]} ${waitingFor.displayName}`
  const customDescription = waiter.describe?.()
  const body =
    customDescription ?? (await formatSelectorSource(waitingFor.selector))
  return `${header}\n    ${body.replaceAll('\n', '\n    ')}`
}

/**
 * Renders the observation picture: pending waits first, then the most
 * recent observations. Async so selector sources can be prettier-canonicalized
 * before rendering.
 */
export async function describeObservationContext(
  snapshot: ReturnType<typeof createObservationSnapshot>
) {
  const lines: string[] = []

  lines.push('Pending waits:')
  if (snapshot.waiters.length === 0) {
    lines.push('  (none)')
  }
  for (const waiter of snapshot.waiters) {
    lines.push('  ' + (await describeWaiter(waiter)))
  }

  const earlier = snapshot.historyLength - snapshot.timeline.length
  lines.push(
    earlier > 0
      ? 'Observed timeline (last ' +
          snapshot.timeline.length +
          ' of ' +
          snapshot.historyLength +
          '):'
      : 'Observed timeline:'
  )
  if (snapshot.timeline.length === 0) {
    lines.push('  (no observations)')
  }
  for (const entry of snapshot.timeline) {
    lines.push(describeObservation(entry))
  }

  return lines.join('\n')
}

const formattedSelectorSources = new Map<string, string>()

/**
 * @internal
 * Removes instrumentation markers from a selector's source and formats it
 * with prettier.
 */
export async function formatSelectorSource(
  selector: (observation: never, wait: never) => unknown
) {
  const stripped = stripInstrumentationMarkers(String(selector))
  const cached = formattedSelectorSources.get(stripped)
  if (cached !== undefined) return cached
  let formatted = stripped
  try {
    const { format } = await import('prettier')
    const prettied = await format(
      `const selector = ${ensureBlockBodiedArrow(stripped)}`,
      {
        parser: 'typescript',
        semi: false,
        singleQuote: true,
        printWidth: 80,
      }
    )
    formatted = prettied.replace(/^const selector = /, '').trimEnd()
  } catch {
    // ponytail: prettier is a nice-to-have; the stripped source is enough when it refuses to parse
  }
  formattedSelectorSources.set(stripped, formatted)
  return formatted
}

function ensureBlockBodiedArrow(source: string): string {
  const trimmed = source.trim()
  let rest = trimmed
  if (rest.startsWith('async ')) {
    rest = rest.slice('async '.length)
  }
  if (rest.startsWith('(')) {
    const paramsEnd = findMatchingParen(rest)
    if (paramsEnd === undefined) return trimmed
    rest = rest.slice(paramsEnd + 1).trimStart()
  } else {
    const identifier = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(rest)
    if (identifier === null) return trimmed
    rest = rest.slice(identifier[0].length).trimStart()
  }
  if (!rest.startsWith('=>')) return trimmed
  const body = rest.slice(2).trim()
  if (body === '' || body.startsWith('{')) return trimmed
  return `${trimmed.slice(0, trimmed.length - body.length)}{\n  return (${body}\n)\n}`
}

// ponytail: hand-rolled param scan skips strings and templates but not regex
// literals in param defaults; prettier refusing to parse a mis-scanned splice
// is the safety net, falling back to the stripped source
function findMatchingParen(source: string): number | undefined {
  let depth = 0
  let quote: string | undefined
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i]
    if (quote !== undefined) {
      if (char === '\\') {
        i += 1
      } else if (char === quote) {
        quote = undefined
      }
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return undefined
}

/**
 * @internal
 * Strips instrumentation markers (`$_$wf`/`$_$w`) that VSCode plugins
 * inject into transpiled function sources. If a plugin's marker shape
 * changes, the instrumented source shows as-is.
 */
export function stripInstrumentationMarkers(source: string) {
  // This targets Wallaby's instrumentation markers, which are probably
  // generated by some open source instrumentation helper. Add another
  // function to target other types of instrumentation markers.
  // ponytail: marker-like text inside literals is out of scope; use syntax-aware stripping if needed.
  return source
    .replace(/var\s+\$_\$\w+\s*=\s*\$_\$wf\(\s*\d+\s*\)\s*;\s*/g, '')
    .replace(/\$_\$w\(\s*\d+\s*,\s*\d+\s*,\s*\$_\$\w+\s*\)\s*,\s*/g, '')
}
