/**
 * dsh-context-overflow-guard
 *
 * Treats provider context-overflow failures that DSH's built-in classifier
 * did not recognize as `CONTEXT_WINDOW_EXCEEDED`, condenses history through
 * the mounted compaction service, and retries the request once per budget.
 *
 * The plugin uses only public DSH extension points:
 *   - `agent/request-finish` (waterfall) for failed model requests
 *   - `compaction/summary-error` (waterfall) to prune oversized summary inputs
 *   - `session/event` and `agent/status` to reset its per-agent retry budget
 *
 * It never imports DSH internals, adds session event types, or stores state on
 * disk. If a future DSH release classifies the wording itself, this guard sees
 * `CONTEXT_WINDOW_EXCEEDED` and simply delegates to `next()`.
 */

export const name = 'context-overflow-guard'
export const inject = []

const CONTEXT_OVERFLOW_CODE = 'CONTEXT_WINDOW_EXCEEDED'
const MAX_RETRIES_LIMIT = 10

/** Context noun phrase shared by the conservative default matchers. */
const CONTEXT_PHRASE = String.raw`(?:the\s+)?(?:(?:model(?:'s)?|maximum|max|allowed|supported|available)\s+)*context(?:\s+(?:length|window|size))?`

/**
 * Default matchers, deliberately narrow. DSH already recognizes most
 * OpenAI/Anthropic/Google overflow wording; these cover `longer/larger than ...
 * context` phrases that its classifier and pi-ai's overflow table miss, notably
 * OpenCode Go's `The input is longer than the model's context length`.
 */
export const DEFAULT_PATTERN_SOURCES = Object.freeze([
  String.raw`\b(?:input|prompt|request|messages?)\b.{0,80}\b(?:(?:is|are|was|were)\s+)?(?:longer|larger|greater|bigger)\s+than\b.{0,80}\b${CONTEXT_PHRASE}\b`,
  String.raw`\b${CONTEXT_PHRASE}\b.{0,40}\b(?:is\s+)?(?:shorter|smaller|less)\s+than\b.{0,40}\b(?:input|prompt|request|messages?)\b`,
  String.raw`\b(?:input|prompt|request|messages?)\b.{0,80}\b(?:exceed(?:s|ed)?|overflows?|overflowed|is\s+larger\s+than)\b.{0,80}\b${CONTEXT_PHRASE}\b`,
])

/**
 * Validate row configuration and compile every configured regular expression.
 * @param {Record<string, unknown> | undefined} raw loader config
 * @returns {{ maxRetries: number, patterns: RegExp[], summaryRecovery: boolean }}
 */
export function resolveConfig(raw = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('context-overflow-guard: config must be an object')
  }
  const allowed = new Set(['maxRetries', 'patterns', 'extraPatterns', 'summaryRecovery'])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) {
      throw new Error(`context-overflow-guard: unknown config key "${key}"`)
    }
  }

  const maxRetries = raw.maxRetries ?? 1
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_RETRIES_LIMIT) {
    throw new Error(
      `context-overflow-guard: maxRetries must be an integer from 0 to ${MAX_RETRIES_LIMIT}`,
    )
  }

  const summaryRecovery = raw.summaryRecovery ?? true
  if (typeof summaryRecovery !== 'boolean') {
    throw new Error('context-overflow-guard: summaryRecovery must be a boolean')
  }

  const patterns = raw.patterns === undefined
    ? DEFAULT_PATTERN_SOURCES.map(source => new RegExp(source, 'i'))
    : compilePatternList(raw.patterns, 'patterns')
  const extraPatterns = raw.extraPatterns === undefined
    ? []
    : compilePatternList(raw.extraPatterns, 'extraPatterns')

  return Object.freeze({
    maxRetries,
    patterns: Object.freeze([...patterns, ...extraPatterns]),
    summaryRecovery,
  })
}

/**
 * Compile a string list of regular expressions with line-level diagnostics.
 * @param {unknown} value
 * @param {string} field
 * @returns {RegExp[]}
 */
function compilePatternList(value, field) {
  if (!Array.isArray(value)) {
    throw new Error(`context-overflow-guard: ${field} must be an array of regular expression strings`)
  }
  return value.map((source, index) => {
    if (typeof source !== 'string' || source.length === 0) {
      throw new Error(`context-overflow-guard: ${field}[${index}] must be a non-empty string`)
    }
    try {
      return new RegExp(source, 'i')
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`context-overflow-guard: ${field}[${index}] is not a valid regular expression: ${detail}`)
    }
  })
}

/**
 * Test a provider error message against the compiled overflow matchers.
 * @param {unknown} message
 * @param {readonly RegExp[]} patterns
 * @returns {boolean}
 */
export function matchesOverflow(message, patterns) {
  if (typeof message !== 'string' || message.length === 0 || patterns.length === 0) return false
  return patterns.some(pattern => pattern.test(message))
}

/**
 * Render an arbitrary thrown value into searchable text, following one cause
 * chain with a depth limit so a hostile or cyclic cause cannot trap us.
 * @param {unknown} error
 * @param {number} [depth]
 * @returns {string}
 */
function errorText(error, depth = 0) {
  if (typeof error === 'string') return error
  if (error === null || error === undefined || typeof error !== 'object' || depth > 3) return ''
  const parts = []
  if (typeof error.message === 'string' && error.message.length > 0) parts.push(error.message)
  if (error.cause !== undefined && error.cause !== error) {
    const cause = errorText(error.cause, depth + 1)
    if (cause.length > 0 && cause !== error.message) parts.push(cause)
  }
  if (parts.length === 0) {
    try { return String(error) } catch { return '' }
  }
  return parts.join(': ')
}

/**
 * Whether a thrown value already carries the harness's canonical overflow code
 * (and therefore belongs to DSH's own recovery path).
 * @param {unknown} error
 * @returns {boolean}
 */
function isClassifiedOverflow(error, depth = 0) {
  if (error === null || typeof error !== 'object' || depth > 3) return false
  if (error.code === CONTEXT_OVERFLOW_CODE) return true
  if (error.failure && error.failure.code === CONTEXT_OVERFLOW_CODE) return true
  return error.cause !== error && error.cause !== undefined && isClassifiedOverflow(error.cause, depth + 1)
}

/** Shorten a single-line log detail without changing the error itself. */
function brief(text, limit = 220) {
  const clean = String(text).replace(/\s+/g, ' ').trim()
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean
}

/**
 * Register the guard in the current DSH profile.
 * @param {any} ctx cordis context
 * @param {Record<string, unknown>} [rawConfig] loader row config
 */
export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  /** @type {WeakMap<object, number>} */
  const retries = new WeakMap()
  /** @type {WeakMap<object, object>} */
  const sessionAgents = new WeakMap()
  const getService = (serviceName) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined
    } catch {
      return undefined
    }
  }
  const summarizeFailure = (failure) => {
    const code = typeof failure?.code === 'string' ? failure.code : 'UNKNOWN'
    const status = failure?.status === undefined ? '' : ` (HTTP ${failure.status})`
    return `${code}${status}`
  }
  /**
   * Resolve a service in the agent's realm first. In Web profiles compaction
   * and the tool-result pruner are mounted inside each agent preset with
   * `isolate`, so `ctx.get('compaction')` on a host plugin sees nothing there;
   * `agentPresets.serviceFor(agent, name)` is the public bridge to that realm.
   * Profiles without presets (TUI/headless) fall back to the host service.
   */
  const getAgentService = (agent, serviceName) => {
    const presets = getService('agentPresets')
    if (presets !== undefined && typeof presets.serviceFor === 'function') {
      try {
        const scoped = presets.serviceFor(agent, serviceName)
        if (scoped !== undefined) return scoped
      } catch {
        // A stale or pre-binding agent can make the preset lookup unavailable;
        // the host service fallback below keeps non-preset profiles working.
      }
    }
    return getService(serviceName)
  }
  const agentForSession = (session) => {
    const agents = getService('agents')
    if (agents === undefined) return undefined
    try {
      if (typeof agents.get === 'function' && typeof session?.id === 'string') {
        const found = agents.get(session.id)
        if (found !== undefined) return found
      }
      if (typeof agents.list === 'function') {
        return agents.list().find(candidate => candidate?.session === session)
      }
    } catch {
      // Session lookup is best-effort; summary pruning falls back to host scope.
    }
    return undefined
  }

  ctx.on('agent/request-finish', async (payload, next) => {
    const { agent, reason, signal } = payload
    if (signal?.aborted) return next()
    if (reason?.kind !== 'error') return next()
    const failure = reason.failure
    if (failure === null || typeof failure !== 'object') return next()
    // Already recognized by DSH (or a newer adapter): never duplicate recovery.
    if (failure.code === CONTEXT_OVERFLOW_CODE) return next()
    const message = typeof failure.message === 'string' ? failure.message : ''
    if (!matchesOverflow(message, config.patterns)) return next()

    const attempted = retries.get(agent) ?? 0
    if (attempted >= config.maxRetries) {
      ctx.logger?.warn?.(
        `context-overflow-guard: overflow wording matched but retry budget is exhausted `
        + `(${attempted}/${config.maxRetries}) for this agent; leaving the ${summarizeFailure(failure)} error to the harness`,
      )
      return next()
    }

    const compaction = getAgentService(agent, 'compaction')
    if (compaction === undefined || typeof compaction.compactIfNeeded !== 'function') {
      ctx.logger?.warn?.(
        'context-overflow-guard: overflow wording matched but no compaction service is mounted; '
        + 'leaving the error to the harness',
      )
      return next()
    }

    const surface = agent?.session?.surface
    const generation = typeof surface?.replaceGeneration === 'number' ? surface.replaceGeneration : undefined
    if (agent?.session !== undefined) sessionAgents.set(agent.session, agent)

    let result = null
    let compactionError
    try {
      result = await compaction.compactIfNeeded(agent, 'context-overflow', signal)
    } catch (error) {
      compactionError = error
    }

    // Cancellation always wins over a completed or partially completed compaction.
    if (signal?.aborted) return next()

    const nextGeneration = agent?.session?.surface?.replaceGeneration
    const progressed = typeof generation === 'number' && typeof nextGeneration === 'number'
      ? nextGeneration > generation
      : result !== null
    if (!progressed) {
      const detail = compactionError === undefined ? 'compaction made no surface progress' : `compaction failed: ${brief(errorText(compactionError))}`
      ctx.logger?.warn?.(
        `context-overflow-guard: matched ${summarizeFailure(failure)} as a context overflow, but ${detail}; `
        + 'preserving the original error',
      )
      return next()
    }

    retries.set(agent, attempted + 1)
    if (compactionError !== undefined) {
      ctx.logger?.warn?.(
        `context-overflow-guard: compaction failed after durable surface progress: ${brief(errorText(compactionError))}; `
        + 'retrying from the replacement surface',
      )
    } else {
      ctx.logger?.info?.(
        `context-overflow-guard: recovered unclassified context overflow from ${summarizeFailure(failure)} `
        + `(${brief(message, 160)}); condensed history and retrying the request`,
      )
    }
    return { kind: 'retry' }
  })

  if (config.summaryRecovery) {
    ctx.on('compaction/summary-error', (payload, next) => {
      const error = payload?.error
      if (isClassifiedOverflow(error)) return next()
      if (!matchesOverflow(errorText(error), config.patterns)) return next()
      const agent = agentForSession(payload?.session)
      const pruner = agent === undefined ? getService('toolResultPruner') : getAgentService(agent, 'toolResultPruner')
      if (pruner === undefined || typeof pruner.pruneSession !== 'function') {
        ctx.logger?.warn?.(
          'context-overflow-guard: summary request failed with an unclassified overflow, but no tool-result pruner is mounted',
        )
        return next()
      }
      try {
        const pruned = pruner.pruneSession(payload.session)
        if (pointsToProgress(pruned)) {
          ctx.logger?.info?.(
            `context-overflow-guard: summary request overflow pruned ${pruned.pruned.length} tool result(s) `
            + `(${pruned.charsRemoved} chars); retrying summarization on the smaller surface`,
          )
          return true
        }
      } catch (pruneError) {
        ctx.logger?.warn?.(`context-overflow-guard: tool-result pruning failed: ${brief(errorText(pruneError))}`)
      }
      return next()
    })
  }

  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'assistant/message') return
    const agent = sessionAgents.get(session)
    if (agent === undefined) return
    retries.delete(agent)
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') retries.delete(agent)
  })
}

/** Whether a prune pass actually landed durable replacements. */
function pointsToProgress(pruned) {
  return pruned !== null && typeof pruned === 'object'
    && Array.isArray(pruned.pruned) && pruned.pruned.length > 0
}
