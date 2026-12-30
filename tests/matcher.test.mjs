import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_PATTERN_SOURCES, matchesOverflow, resolveConfig } from '../index.js'

const patterns = resolveConfig({}).patterns

test('matches the observed OpenCode Go context-length wording', () => {
  const observed = '400: {"type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] The input is longer than the model\'s context length trace_id: a82219da2edd771a26732dfd47377f31"}'
  assert.equal(matchesOverflow(observed, patterns), true)
  assert.equal(matchesOverflow("The input is longer than the model's context length", patterns), true)
})

test('matches conservative longer/larger-than-context variants', () => {
  const cases = [
    "The input is longer than the maximum context length",
    "Input length is greater than the available context window",
    "Prompt tokens are larger than the model's context size",
    "Context window is smaller than the prompt",
    "The request exceeds the model's context length",
  ]
  for (const message of cases) {
    assert.equal(matchesOverflow(message, patterns), true, message)
  }
})

test('does not match unrelated provider errors', () => {
  const cases = [
    'invalid_request_error: unknown parameter temperature',
    'rate limit exceeded',
    '[400001] The request is invalid: the request was rejected by an internal MaaS component',
    'The input is longer than expected',
    'The tool result was truncated',
    'context length',
    '',
    null,
    undefined,
  ]
  for (const message of cases) {
    assert.equal(matchesOverflow(message, patterns), false, String(message))
  }
})

test('patterns option replaces defaults and extraPatterns appends', () => {
  const custom = resolveConfig({ patterns: ['^CUSTOM_OVERFLOW$'] })
  assert.equal(custom.patterns.length, 1)
  assert.equal(matchesOverflow('CUSTOM_OVERFLOW', custom.patterns), true)
  assert.equal(matchesOverflow("The input is longer than the model's context length", custom.patterns), false)

  const extra = resolveConfig({ extraPatterns: ['^ANOTHER_OVERFLOW$'] })
  assert.equal(extra.patterns.length, DEFAULT_PATTERN_SOURCES.length + 1)
  assert.equal(matchesOverflow('ANOTHER_OVERFLOW', extra.patterns), true)
  assert.equal(matchesOverflow("The input is longer than the model's context length", extra.patterns), true)
})

test('empty patterns list disables all matching', () => {
  assert.deepEqual(resolveConfig({ patterns: [] }).patterns, [])
})

test('rejects invalid configuration', () => {
  assert.throws(() => resolveConfig(null), /config must be an object/)
  assert.throws(() => resolveConfig([]), /config must be an object/)
  assert.throws(() => resolveConfig({ maxRetries: -1 }), /maxRetries/)
  assert.throws(() => resolveConfig({ maxRetries: 1.5 }), /maxRetries/)
  assert.throws(() => resolveConfig({ maxRetries: 11 }), /maxRetries/)
  assert.throws(() => resolveConfig({ maxRetries: '1' }), /maxRetries/)
  assert.throws(() => resolveConfig({ summaryRecovery: 'yes' }), /summaryRecovery/)
  assert.throws(() => resolveConfig({ mystery: true }), /unknown config key/)
  assert.throws(() => resolveConfig({ patterns: 'not-a-list' }), /patterns must be an array/)
  assert.throws(() => resolveConfig({ extraPatterns: [123] }), /extraPatterns\[0\]/)
  assert.throws(() => resolveConfig({ extraPatterns: [''] }), /extraPatterns\[0\]/)
  assert.throws(() => resolveConfig({ extraPatterns: ['('] }), /not a valid regular expression/)
})

test('accepts boundary retry values', () => {
  assert.equal(resolveConfig({ maxRetries: 0 }).maxRetries, 0)
  assert.equal(resolveConfig({ maxRetries: 10 }).maxRetries, 10)
  assert.equal(resolveConfig({ summaryRecovery: false }).summaryRecovery, false)
  assert.equal(resolveConfig({}).summaryRecovery, true)
})
