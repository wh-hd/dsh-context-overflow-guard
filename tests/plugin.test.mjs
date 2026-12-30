import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../index.js'

const OVERFLOW = "The input is longer than the model's context length"
const OBSERVED = '400: {"type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] The input is longer than the model\'s context length trace_id: a82219da2edd771a26732dfd47377f31"}'

function createHarness(config = {}) {
  const listeners = new Map()
  const services = {}
  const logs = []
  const ctx = {
    on(type, listener) {
      const list = listeners.get(type) ?? []
      list.push(listener)
      listeners.set(type, list)
      return () => {
        const current = listeners.get(type) ?? []
        const index = current.indexOf(listener)
        if (index >= 0) current.splice(index, 1)
      }
    },
    get(name) { return services[name] },
    logger: {
      info: (...args) => logs.push({ level: 'info', message: args.join(' ') }),
      warn: (...args) => logs.push({ level: 'warn', message: args.join(' ') }),
    },
  }
  apply(ctx, config)
  const emit = (type, ...args) => {
    for (const listener of [...(listeners.get(type) ?? [])]) listener(...args)
  }
  const waterfall = (type, payload, terminal) => {
    const chain = [...(listeners.get(type) ?? [])]
    const step = (index) => index >= chain.length
      ? terminal()
      : chain[index](payload, () => step(index + 1))
    return step(0)
  }
  return { ctx, emit, waterfall, logs, services, listeners }
}

function makeAgent() {
  const session = { id: 'session-guard-test', surface: { replaceGeneration: 0 } }
  return { session, ctx: {} }
}

function payloadFor(agent, overrides = {}) {
  const failure = {
    message: overrides.message ?? OBSERVED,
    code: overrides.code ?? 'INVALID_REQUEST',
    status: overrides.status ?? 400,
  }
  return {
    agent,
    turn: 1,
    step: 1,
    config: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
    reason: { kind: 'error', failure },
    signal: overrides.signal ?? new AbortController().signal,
  }
}

function advancingCompaction(harness) {
  const calls = []
  harness.services.compaction = {
    async compactIfNeeded(agent, trigger, signal) {
      calls.push({ agent, trigger, signal })
      agent.session.surface.replaceGeneration += 1
      return { shadowedSeqs: [1] }
    },
  }
  return calls
}

test('recovers an unclassified overflow through compaction and retry', async () => {
  const harness = createHarness()
  const calls = advancingCompaction(harness)
  const agent = makeAgent()
  const payload = payloadFor(agent)
  let nextCalls = 0
  const result = await harness.waterfall('agent/request-finish', payload, async () => {
    nextCalls += 1
    return 'NEXT'
  })
  assert.deepEqual(result, { kind: 'retry' })
  assert.equal(nextCalls, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].agent, agent)
  assert.equal(calls[0].trigger, 'context-overflow')
  assert.equal(calls[0].signal, payload.signal)
  assert.equal(agent.session.surface.replaceGeneration, 1)
  assert.ok(harness.logs.some(entry => entry.level === 'info' && entry.message.includes('recovered unclassified context overflow')))
})

test('passes through a failure the harness already classified as overflow', async () => {
  const harness = createHarness()
  const calls = advancingCompaction(harness)
  const agent = makeAgent()
  let nextCalls = 0
  const result = await harness.waterfall(
    'agent/request-finish',
    payloadFor(agent, { code: 'CONTEXT_WINDOW_EXCEEDED' }),
    async () => { nextCalls += 1; return 'NEXT' },
  )
  assert.equal(result, 'NEXT')
  assert.equal(nextCalls, 1)
  assert.equal(calls.length, 0)
})

test('ignores unrelated failures and aborted requests', async () => {
  const harness = createHarness()
  const calls = advancingCompaction(harness)
  const agent = makeAgent()
  const terminal = async () => 'NEXT'
  assert.equal(await harness.waterfall('agent/request-finish', payloadFor(agent, { message: 'invalid parameter temperature' }), terminal), 'NEXT')
  const aborted = payloadFor(agent, {})
  aborted.reason = { kind: 'aborted', failure: aborted.reason.failure }
  assert.equal(await harness.waterfall('agent/request-finish', aborted, terminal), 'NEXT')
  const cancelSignal = new AbortController()
  cancelSignal.abort()
  assert.equal(await harness.waterfall('agent/request-finish', payloadFor(agent, { signal: cancelSignal.signal }), terminal), 'NEXT')
  assert.equal(calls.length, 0)
})

test('does nothing without a compaction service', async () => {
  const harness = createHarness()
  const agent = makeAgent()
  const result = await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT')
  assert.equal(result, 'NEXT')
  assert.ok(harness.logs.some(entry => entry.level === 'warn' && entry.message.includes('no compaction service')))
})

test('preserves the original error when compaction makes no surface progress', async () => {
  const harness = createHarness()
  harness.services.compaction = { async compactIfNeeded() { return null } }
  const agent = makeAgent()
  const result = await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT')
  assert.equal(result, 'NEXT')
  assert.ok(harness.logs.some(entry => entry.level === 'warn' && entry.message.includes('no surface progress')))
})

test('preserves the original error when compaction throws before progress', async () => {
  const harness = createHarness()
  harness.services.compaction = { async compactIfNeeded() { throw new Error('summary request failed') } }
  const agent = makeAgent()
  const result = await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT')
  assert.equal(result, 'NEXT')
  assert.ok(harness.logs.some(entry => entry.level === 'warn' && entry.message.includes('summary request failed')))
})

test('retries from the replacement surface if compaction threw after durable progress', async () => {
  const harness = createHarness()
  harness.services.compaction = {
    async compactIfNeeded(agent) {
      agent.session.surface.replaceGeneration += 1
      throw new Error('summary request failed after prune')
    },
  }
  const agent = makeAgent()
  const result = await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT')
  assert.deepEqual(result, { kind: 'retry' })
  assert.ok(harness.logs.some(entry => entry.level === 'warn' && entry.message.includes('durable surface progress')))
})

test('honors maxRetries and resets after an assistant message', async () => {
  const harness = createHarness({ maxRetries: 1 })
  const calls = advancingCompaction(harness)
  const agent = makeAgent()
  const terminal = async () => 'NEXT'
  assert.deepEqual(
    await harness.waterfall('agent/request-finish', payloadFor(agent), terminal),
    { kind: 'retry' },
  )
  assert.equal(await harness.waterfall('agent/request-finish', payloadFor(agent), terminal), 'NEXT')
  assert.equal(calls.length, 1)
  assert.ok(harness.logs.some(entry => entry.level === 'warn' && entry.message.includes('budget is exhausted')))

  harness.emit('session/event', agent.session, { type: 'assistant/message' })
  assert.deepEqual(
    await harness.waterfall('agent/request-finish', payloadFor(agent), terminal),
    { kind: 'retry' },
  )
  assert.equal(calls.length, 2)
})

test('resets the retry budget when the agent becomes idle', async () => {
  const harness = createHarness({ maxRetries: 1 })
  const calls = advancingCompaction(harness)
  const agent = makeAgent()
  const terminal = async () => 'NEXT'
  assert.deepEqual(await harness.waterfall('agent/request-finish', payloadFor(agent), terminal), { kind: 'retry' })
  assert.equal(await harness.waterfall('agent/request-finish', payloadFor(agent), terminal), 'NEXT')
  harness.emit('agent/status', { agent, status: 'idle' })
  assert.deepEqual(await harness.waterfall('agent/request-finish', payloadFor(agent), terminal), { kind: 'retry' })
  assert.equal(calls.length, 2)
})

test('maxRetries 0 leaves every failure untouched', async () => {
  const harness = createHarness({ maxRetries: 0 })
  const calls = advancingCompaction(harness)
  const agent = makeAgent()
  assert.equal(await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT'), 'NEXT')
  assert.equal(calls.length, 0)
})

test('supports custom patterns for a provider-specific wording', async () => {
  const harness = createHarness({ patterns: ['^ROUTE_OVER_CAPACITY$'] })
  const calls = advancingCompaction(harness)
  const agent = makeAgent()
  const terminal = async () => 'NEXT'
  assert.equal(await harness.waterfall('agent/request-finish', payloadFor(agent), terminal), 'NEXT')
  assert.deepEqual(
    await harness.waterfall('agent/request-finish', payloadFor(agent, { message: 'ROUTE_OVER_CAPACITY' }), terminal),
    { kind: 'retry' },
  )
  assert.equal(calls.length, 1)
})

test('falls back to a successful compaction result when surface generation is unavailable', async () => {
  const harness = createHarness()
  harness.services.compaction = { async compactIfNeeded() { return { shadowedSeqs: [1] } } }
  const agent = { session: {} }
  const result = await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT')
  assert.deepEqual(result, { kind: 'retry' })
})

test('summary overflow recovery prunes tool results and asks for a retry', () => {
  const harness = createHarness()
  const pruned = []
  harness.services.toolResultPruner = {
    pruneSession(session) {
      pruned.push(session)
      return { pruned: [{ originalSeq: 3 }], charsRemoved: 4200 }
    },
  }
  const session = { surface: {} }
  const result = harness.waterfall(
    'compaction/summary-error',
    { session, sourceEventSeqs: [3], error: new Error(OBSERVED) },
    () => false,
  )
  assert.equal(result, true)
  assert.deepEqual(pruned, [session])
  assert.ok(harness.logs.some(entry => entry.level === 'info' && entry.message.includes('pruned 1 tool result')))
})

test('summary overflow recovery leaves recognized overflows to the harness', () => {
  const harness = createHarness()
  let pruneCalls = 0
  harness.services.toolResultPruner = { pruneSession() { pruneCalls += 1; return { pruned: [{}], charsRemoved: 1 } } }
  const error = Object.assign(new Error(OBSERVED), { code: 'CONTEXT_WINDOW_EXCEEDED' })
  const result = harness.waterfall(
    'compaction/summary-error',
    { session: {}, sourceEventSeqs: [3], error },
    () => false,
  )
  assert.equal(result, false)
  assert.equal(pruneCalls, 0)
})

test('summary overflow recovery delegates when it cannot prune', () => {
  const harness = createHarness()
  harness.services.toolResultPruner = { pruneSession() { return { pruned: [], charsRemoved: 0 } } }
  assert.equal(
    harness.waterfall('compaction/summary-error', { session: {}, sourceEventSeqs: [], error: new Error(OBSERVED) }, () => 'NEXT'),
    'NEXT',
  )
  harness.services.toolResultPruner = { pruneSession() { throw new Error('prune failed') } }
  assert.equal(
    harness.waterfall('compaction/summary-error', { session: {}, sourceEventSeqs: [], error: new Error(OBSERVED) }, () => 'NEXT'),
    'NEXT',
  )
  assert.ok(harness.logs.some(entry => entry.level === 'warn' && entry.message.includes('prune failed')))
})

test('summary overflow recovery skips non-matching errors and can be disabled', () => {
  const harness = createHarness()
  let pruneCalls = 0
  harness.services.toolResultPruner = { pruneSession() { pruneCalls += 1; return { pruned: [{}], charsRemoved: 1 } } }
  const terminal = () => 'NEXT'
  assert.equal(
    harness.waterfall('compaction/summary-error', { session: {}, sourceEventSeqs: [], error: new Error('unrelated failure') }, terminal),
    'NEXT',
  )
  assert.equal(pruneCalls, 0)

  const disabled = createHarness({ summaryRecovery: false })
  let disabledPruneCalls = 0
  disabled.services.toolResultPruner = { pruneSession() { disabledPruneCalls += 1; return { pruned: [{}], charsRemoved: 1 } } }
  assert.equal(
    disabled.waterfall('compaction/summary-error', { session: {}, sourceEventSeqs: [], error: new Error(OBSERVED) }, terminal),
    'NEXT',
  )
  assert.equal(disabledPruneCalls, 0)
})

test('prefers the agent preset\'s isolated compaction service over the host service', async () => {
  const harness = createHarness()
  const rootCalls = []
  harness.services.compaction = { async compactIfNeeded() { rootCalls.push('root'); return null } }
  const scopedCalls = []
  harness.services.agentPresets = {
    serviceFor(agent, serviceName) {
      if (serviceName !== 'compaction') return undefined
      return {
        async compactIfNeeded(calledAgent, trigger) {
          scopedCalls.push({ calledAgent, trigger })
          calledAgent.session.surface.replaceGeneration += 1
          return { shadowedSeqs: [1] }
        },
      }
    },
  }
  const agent = makeAgent()
  const result = await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT')
  assert.deepEqual(result, { kind: 'retry' })
  assert.equal(scopedCalls.length, 1)
  assert.equal(scopedCalls[0].calledAgent, agent)
  assert.equal(scopedCalls[0].trigger, 'context-overflow')
  assert.equal(rootCalls.length, 0)
})

test('falls back to the host compaction service when no preset service is available', async () => {
  const harness = createHarness()
  const rootCalls = []
  harness.services.compaction = {
    async compactIfNeeded(agent) {
      rootCalls.push(agent)
      agent.session.surface.replaceGeneration += 1
    },
  }
  harness.services.agentPresets = { serviceFor() { return undefined } }
  const agent = makeAgent()
  const result = await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT')
  assert.deepEqual(result, { kind: 'retry' })
  assert.deepEqual(rootCalls, [agent])
})

test('summary recovery resolves the tool-result pruner inside the agent preset', () => {
  const harness = createHarness()
  const agent = makeAgent()
  let rootPruneCalls = 0
  let scopedPruneCalls = 0
  harness.services.agents = { get(id) { return id === agent.session.id ? agent : undefined } }
  harness.services.toolResultPruner = {
    pruneSession() { rootPruneCalls += 1; return { pruned: [{}], charsRemoved: 1 } },
  }
  harness.services.agentPresets = {
    serviceFor(target, serviceName) {
      if (target !== agent || serviceName !== 'toolResultPruner') return undefined
      return {
        pruneSession(session) {
          scopedPruneCalls += 1
          assert.equal(session, agent.session)
          return { pruned: [{ originalSeq: 9 }], charsRemoved: 2048 }
        },
      }
    },
  }
  const result = harness.waterfall(
    'compaction/summary-error',
    { session: agent.session, sourceEventSeqs: [9], error: new Error(OBSERVED) },
    () => false,
  )
  assert.equal(result, true)
  assert.equal(scopedPruneCalls, 1)
  assert.equal(rootPruneCalls, 0)
})

test('falls back to the host service when the preset lookup throws', async () => {
  const harness = createHarness()
  let hostCalls = 0
  harness.services.compaction = {
    async compactIfNeeded(agent) { hostCalls += 1; agent.session.surface.replaceGeneration += 1 },
  }
  harness.services.agentPresets = { serviceFor() { throw new Error('preset not mounted') } }
  const agent = makeAgent()
  assert.deepEqual(await harness.waterfall('agent/request-finish', payloadFor(agent), async () => 'NEXT'), { kind: 'retry' })
  assert.equal(hostCalls, 1)
})

test('finds the agent by scanning the registry when direct lookup is unavailable', () => {
  const harness = createHarness()
  const agent = makeAgent()
  let calls = 0
  harness.services.agents = {
    get() { return undefined },
    list() { return [agent] },
  }
  harness.services.agentPresets = {
    serviceFor(target, name) {
      if (target !== agent || name !== 'toolResultPruner') return undefined
      return { pruneSession() { calls += 1; return { pruned: [{}], charsRemoved: 10 } } }
    },
  }
  assert.equal(
    harness.waterfall('compaction/summary-error', { session: agent.session, sourceEventSeqs: [], error: new Error(OBSERVED) }, () => false),
    true,
  )
  assert.equal(calls, 1)
})
