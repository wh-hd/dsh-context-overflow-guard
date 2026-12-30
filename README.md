# dsh-context-overflow-guard

A small [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) plugin that restores context-overflow recovery when a model provider reports an overflow with wording the built-in classifier does not recognize.

[中文文档](README.zh.md)

## The problem

DSH 0.4.0-rc.1 recognizes many provider overflow messages, condenses the conversation, and retries the request. Some upstreams use wording outside its patterns. OpenCode Go, for example, returns an HTTP 400 like this:

```text
400: {"type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] The input is longer than the model's context length trace_id: ..."}
```

DSH's `isContextWindowExceededError` and pi-ai's overflow patterns both miss that exact wording, so the failure is recorded as `INVALID_REQUEST` instead of `CONTEXT_WINDOW_EXCEEDED`. `dsh-compaction-basic` only starts overflow recovery for `CONTEXT_WINDOW_EXCEEDED`; pressing **Continue** then resends the same oversized prompt and fails again — especially after automatic pressure compaction has been paused by three failed attempts.

## What the guard does

- On `agent/request-finish`, when an error was **not** already classified as `CONTEXT_WINDOW_EXCEEDED` but its message matches an overflow wording, resolve the agent's compaction service and call `compactIfNeeded(agent, 'context-overflow', signal)`.
- Retry only when compaction made durable surface progress (the surface replacement generation advanced, or a compaction result was returned on older surfaces). The retry budget is per agent, defaults to one, and resets on a successful assistant message or when the agent becomes idle.
- On `compaction/summary-error`, when a summary request fails with the same unrecognized wording, prune oversized tool results through `toolResultPruner` and ask summarization to retry.
- Delegate to `next()` for recognized overflows, unrelated errors, aborts, missing services, exhausted budgets, and compactions that make no progress. If a future DSH release classifies the wording itself, this guard becomes a no-op.
- Resolve compaction and pruning inside the agent's preset realm (`agentPresets.serviceFor(agent, name)`) when presets isolate them, with a host-service fallback for TUI/headless profiles.
- Store no data, add no session event types, and make no model calls of its own; the only model call is the compaction backend's normal summary request.

## Requirements

- DSH `^0.4.0-rc.1` (developed and verified against 0.4.0-rc.1).
- A compaction backend that provides `ctx.compaction.compactIfNeeded`, normally `@deepseek-ai/dsh-compaction-basic`. Web profiles mount it per preset; the guard uses `agentPresets.serviceFor` to reach that isolated instance.
- Optional: `@deepseek-ai/dsh-compaction-tool-result-pruner` for summary-request pruning. Request-overflow recovery still works without it.

## Install

1. Clone or download this repository to a local directory:

   ```sh
   git clone https://github.com/wh-hd/dsh-context-overflow-guard.git
   ```
2. Open DSH's **Plugins** page, choose **Add plugin**, and select this directory (the folder containing `package.json` and `cordis.patch.yml`).
3. Make sure the inserted row **context-overflow-guard** is enabled. With HMR active the profile recomposes immediately; otherwise restart DSH.
4. In a long session, send the next message or retry the failed turn as usual. If the provider reports the unrecognized overflow wording, the guard compacts and retries.

The plugin is also structured as a normal DSH bundle, so package-manager installations point at this directory or at a published package with the same name.

## Configuration

The bundle inserts this row at profile scope:

```yaml
- id: context-overflow-guard
  name: dsh-context-overflow-guard
  config: {}
```

Override it in the profile's `cordis.patch.yml` (or your configuration layer) when you need to tune it:

```yaml
- id: context-overflow-guard
  name: dsh-context-overflow-guard
  config:
    maxRetries: 1
    summaryRecovery: true
    # patterns: []              # replace the built-in matchers
    # extraPatterns:
    #   - 'your provider-specific overflow wording'
```

| Option | Default | Meaning |
|---|---|---|
| `maxRetries` | `1` | Consecutive overflow recoveries this guard may trigger for one agent, from 0 to 10. Reset by an `assistant/message` on the same session or when the agent becomes idle. |
| `patterns` | built-in matchers | Array of JavaScript regular-expression strings (case-insensitive) used instead of the built-in matchers. An empty array disables overflow matching. |
| `extraPatterns` | `[]` | Additional regex strings appended to the effective matcher list. |
| `summaryRecovery` | `true` | Prune over-budget tool results when a compaction summary request fails with an unrecognized overflow wording. |

The default matchers cover the observed wording (`The input is longer than the model's context length`) and conservative variants that say an input, prompt, request, or message is longer/larger/greater than a model/maximum/allowed/supported context length, window, or size. They are deliberately narrow: a message must tie the oversized input to a model context bound. Override `patterns` if your provider uses different wording.

## Behaviour and limits

- The failed request remains recorded as an `INVALID_REQUEST` attempt; this plugin initiates the retry but does not rewrite DSH's durable error classification.
- Compaction needs safe, compactable history. A single unread request envelope that is too large on its own cannot be fixed by condensing older history.
- The model's configured `contextWindow` must still be realistic. This plugin handles the error-wording gap, not a misconfigured model capacity or broken credentials.
- `compaction/summary-error` recovery can only shorten oversized tool results through the mounted pruner; if a summary request still cannot fit after pruning, the guard returns to DSH and the original failure is preserved.
- Only the public DSH extension points are used: `agent/request-finish`, `compaction/summary-error`, `session/event`, `agent/status`, `agentPresets.serviceFor`, `ctx.compaction`, and `ctx.toolResultPruner`. No DSH internals are imported and the plugin has no runtime dependencies.

## Verification

Automated checks and a real DSH 0.4.0-rc.1 end-to-end run are recorded in [docs/VERIFICATION.md](docs/VERIFICATION.md). The end-to-end run triggered the exact overflow wording through a mock upstream and observed compaction plus a successful retry.

## Development

```sh
node --test
node tools/check-package.mjs
npm run verify        # both of the above, cross-platform
npm pack --dry-run    # inspect the publish set
```

Requires Node.js 22.13 or newer. The test suite exercises matching, configuration validation, retry budgets, preset-scoped service resolution, cancellation, partial compaction failures, and summary pruning against a fake Cordis context. See [MAINTENANCE.md](MAINTENANCE.md) for compatibility and release policy.

## Upstream feedback

The gap was reported to DeepSeek Harness: [discussion #16997](https://github.com/deepseek-ai/deepseek-harness/discussions/16997). The report, minimal core fix, and test cases are recorded in [docs/UPSTREAM_FEEDBACK.md](docs/UPSTREAM_FEEDBACK.md). Once DSH recognizes this wording natively, the guard can be removed; its fallback is designed to stay dormant after that fix.

## Security

This is a Host plugin: installing it executes its code in the DSH profile host process. Review it first; it has no dependencies, no network access of its own, no credential handling, and writes nothing outside the session through DSH's public services. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
