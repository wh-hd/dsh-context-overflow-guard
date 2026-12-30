# Verification record

## Automated checks

- Unit tests: 28 tests, 0 failures (Node 24.22.3 on Windows; CI also runs Node 22 and 24 on Ubuntu and Windows).
- `node tools/check-package.mjs` passes; `npm pack --dry-run` includes the expected runtime files.
- Icon rendered in light and dark previews at 24, 36, 56 and 128 px; the 36×36 SVG has no external resources.
- Installed into a DSH Desktop 0.4.0-rc.1 profile manually as a local bundle: bundle listed as installed/enabled, plugin row `include:context-overflow-guard` is `active`.

## End-to-end test in a real DSH host

Date: 2026-12-30. Environment: isolated scratch `DSH_HOME`, DSH 0.4.0-rc.1 CLI with the shipped `headless` profile, plugin loaded from the workspace package, and a local OpenAI-compatible mock server. The mock server returns:

1. `"Alpha remembered."` for the first seeded turn;
2. HTTP 400 `{"type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] The input is longer than the model's context length trace_id: mock-e2e-1"}` on the next turn;
3. a summary when the request contains the compaction instruction;
4. `"Recovered after compaction."` after compaction.

The first headless run (`remember alpha`) persisted a session with an assistant message. A second run reused that session with `--session-id` and task `trigger overflow now`.

Observed result: exit code 0, final output `Recovered after compaction.`

Mock-server request order:

1. overflow 400
2. compaction summary request
3. retry request, answered successfully

Session events for turn 2:

- `assistant/attempt` — `INVALID_REQUEST: 400: {"type":"invalid_request_error","message":"Upstream request failed: [invalid_request_error] The input is longer than the model's context length ..."}`
- `compaction/start` (`turn: 2`)
- `compaction/summary` (shadowed seqs `9,10,11,16`, generated summary text)
- `user/message` with a `compact-checkpoint` source
- `compaction/end`
- `assistant/message` (retry succeeded)
- `turn/end` — `{"kind":"completed"}`

This exercises real Cordis event delivery, the plugin's `agent/request-finish` listener, DSH's compaction policy and checkpoint write, and the retry path in the agent loop.

## Verification limits

- The end-to-end test used the headless profile, where `compaction` is a host service. In Desktop/Web profiles the service is isolated inside each agent preset; the plugin resolves it with `agentPresets.serviceFor(agent, 'compaction')`. That resolution and fallback are covered by unit tests, but a full Web/Desktop preset session has not been driven through a forced overflow in this test.
- The originally stuck Desktop session has not been re-triggered through this plugin; it was already manually compacted with `/compact` and resumed normal turns. The next real overflow on Desktop will be the first live confirmation of the preset-scoped path.
