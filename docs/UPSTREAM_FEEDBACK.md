# Upstream feedback: context-overflow wording is not recognized

This is the GitHub Discussions report prepared for the DeepSeek Harness project (the project's [CONTRIBUTING.md](https://github.com/deepseek-ai/deepseek-harness/blob/master/CONTRIBUTING.zh.md) asks for bug reports in GitHub Discussions rather than external pull requests). Posting status is recorded at the bottom.

## Title

Context-overflow detection misses "The input is longer than the model's context length" (OpenCode Go, DSH 0.4.0-rc.1)

## Summary

OpenCode Go can reject a request with HTTP 400 and this body:

```text
{"type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] The input is longer than the model's context length trace_id: <id>"}
```

DSH 0.4.0-rc.1 classifies this as `INVALID_REQUEST`. It is not recognized as a context overflow by either:

- `isContextWindowExceededError` in `@deepseek-ai/dsh-llm` (`packages/llm/llm/src/error.ts`), or
- `isContextOverflow` in `@earendil-works/pi-ai` (`dist/utils/overflow.js`).

Because `dsh-compaction-basic` triggers overflow recovery only for `CONTEXT_WINDOW_EXCEEDED`, the request is not compacted or retried; pressing **Continue** resends the same oversized prompt and loops on the 400.

## Related reports

- [#14231](https://github.com/deepseek-ai/deepseek-harness/discussions/14231) — `Input too long: model limit N tokens, requested M tokens` is misclassified as `INVALID_REQUEST`. Same recovery gap, different wording.
- [#9434](https://github.com/deepseek-ai/deepseek-harness/discussions/9434) — OpenCode Go `deepseek-v4.1-flash` has a 2^20 (1,048,576) window and its output reservation can trigger 400s. This report is about the provider's input-too-long wording, not the output-reserve behaviour.
- [#16388](https://github.com/deepseek-ai/deepseek-harness/discussions/16388) — context-overflow recovery can resend the same oversized prefix; relevant to the paused-compaction path below.

## Environment

- DSH Desktop 0.4.0-rc.1 (Windows 11, Node 24.22.3)
- Provider: `opencode-go`, model: `deepseek-v4.1-flash`, configured `contextWindow: 1000000`, `maxTokens: 384000`
- Agent preset: `ptc` (preset-isolated compaction with `@deepseek-ai/dsh-compaction-basic` + tool-result pruner)
- Session observed: 39 turns / 430 steps.

## Reproduction (what we observed)

1. A long session grows toward the window. At turn 26 the automatic pressure compaction starts at about `902,164` usage-anchored tokens. The first three attempts all fail because the route's upstream connection times out (10 s connect timeout). DSH's `maxPressureFailures` default is 3, so step-boundary compaction pauses for that route.
2. The session continues for several turns. The last successful request (turn 30, step 47) reports `inputTokens 5,218 + cacheReadTokens 1,038,336 = 1,043,554` prompt tokens (plus `outputTokens 661`; `totalTokens 1,044,215`). This is consistent with the 2^20 (1,048,576) window reported in #9434, not the configured 1,000,000.
3. The next step adds a tool result and the next request crosses the provider's input limit, returning the 400 above. There are 10 such failures (the initial one plus nine **Continue** clicks) with no `compaction/*` event in between.

We reproduced the classifier result directly against the installed 0.4.0-rc.1 bundles:

```js
// Returns false for both the raw message and the full "400: {...}" text:
isContextWindowExceededError(
  "Upstream request failed: [invalid_request_error] The input is longer than the model's context length trace_id: ..."
)
// => false
```

`pi-ai`'s closest pattern currently requires parenthesized counts:

```js
/input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i
```

OpenCode Go's wording has no counts, so it does not match. DSH then falls through to its 400 rule in `dsh-llm-pi-ai/src/stream.ts` and assigns `INVALID_REQUEST`.

## Expected behaviour

A provider error that explicitly says the input is longer than the model's context length should map to `CONTEXT_WINDOW_EXCEEDED`, so `dsh-compaction-basic` can condense history and retry once (`maxOverflowRetries`).

## Suggested minimal fix

In `dsh-llm/src/error.ts`, extend the "exceeds model context" family with the longer/larger/greater wording. For example:

```js
// Current EXCEEDS_MODEL_CONTEXT only lists exceed/overflow/is larger than.
const EXCEEDS_MODEL_CONTEXT = new RegExp(
  String.raw`\b(?:input|prompt|request|messages?)\b.{0,80}\b`
  + String.raw`(?:exceed(?:s|ed)?|overflows?|overflowed|is\s+(?:larger|longer|greater|bigger)\s+than)\b.{0,80}\b`
  + String.raw`(?:the\s+)?(?:model(?:'s)?\s+)?context(?:\s+(?:length|window))?\b`,
  `i`,
)
```

Alternatively, make the pi-ai pattern accept optional token counts:

```js
/input(?: \(\d+ tokens\))? is longer than the model'?s context length(?: \(\d+ tokens\))?/i
```

Either change makes the DSH-side classifier catch the attached message; adding both gives defense in depth across adapters. Suggested tests (msg should classify as overflow, while `"The input is longer than expected"` must not):

- `The input is longer than the model's context length`
- `400: {"type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] The input is longer than the model's context length trace_id: abc"}`
- `The input is longer than the model's maximum context length`
- `Input length is greater than the available context window`
- `Context window is smaller than the prompt`

## Workaround

While DSH's classifier does not cover this wording, the companion plugin [dsh-context-overflow-guard](https://github.com/wh-hd/dsh-context-overflow-guard) listens to `agent/request-finish`, treats the matched wording as a context overflow, invokes `compactIfNeeded(agent, 'context-overflow', signal)` on the agent's (preset-scoped) compaction service, and retries when the surface changed. It stays dormant once DSH recognizes the wording itself. The plugin is a bridge for long sessions, not a replacement for the core fix.

## Posting status

- [x] Posted to GitHub Discussions: https://github.com/deepseek-ai/deepseek-harness/discussions/16997 (2026-12-30)
- [ ] Maintainer response / linked fix
