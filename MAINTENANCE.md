# Maintenance policy

## Scope

`dsh-context-overflow-guard` is a compatibility guard for a provider error-wording gap in DSH's context-overflow classifier. It is intentionally small and should shrink toward zero value once DSH recognizes the wording natively.

- **Keep using public extension points only:** `agent/request-finish`, `compaction/summary-error`, `session/event`, `agent/status`, `agentPresets.serviceFor`, `ctx.compaction`, `ctx.toolResultPruner`. Do not import DSH internals or patch DSH files.
- **Do not amplify damage:** any recovery must be gated on an explicit overflow-wording match, an unchanged surface must never retry, and retries must stay bounded and reset on success/idle.
- **No hidden I/O:** no network, filesystem, credentials, or new session event types. The only model call is the normal compaction summary call made by DSH.

## DSH compatibility checklist

For each DSH release (especially 0.4.x and any 0.5.0):

1. Confirm the installed DSH version and compare `engines.dsh` in `package.json`.
2. Re-run the unit tests and package check: `npm run verify`.
3. Install the bundle into a scratch profile or a safe profile; verify:
   - the **Plugins** page lists "Context overflow guard" with the expected title/description/icon,
   - the `context-overflow-guard` row is active,
   - a request failure carrying the observed wording triggers compaction and a retry,
   - one carrying `CONTEXT_WINDOW_EXCEEDED` is left to DSH.
4. Verify preset-isolated compaction still resolves through `agentPresets.serviceFor(agent, 'compaction')` in Web profiles, and host-service fallback in TUI/headless profiles.
5. Check the DSH changelog for changes to `isContextWindowExceededError`, `agent/request-finish`, `compaction/summary-error`, `agentPresets.serviceFor`, or compaction retry semantics.
6. Update `README.md`, `README.zh.md`, and `CHANGELOG.md`; bump the version using SemVer; tag and push.

When DSH's own classifier starts recognizing the wording, the guard observes `CONTEXT_WINDOW_EXCEEDED` and returns `next()`; no immediate code change is required. Mark the package deprecated in the README/CHANGELOG, keep the last compatible release, and archive the repository once the supported DSH cohort no longer needs it.

## Release process

1. Update `CHANGELOG.md` (Added / Changed / Fixed / Compatibility).
2. Run `npm run verify` and `npm pack --dry-run`; install the packed tarball or directory into a scratch DSH profile and complete the compatibility checklist.
3. Bump `version` in `package.json` following SemVer:
   - patch: wording fix, docs, test-only changes;
   - minor: new config option or backward-compatible behaviour;
   - major: incompatible config or DSH range.
4. Commit, tag `vX.Y.Z`, and push `main` plus the tag. The `release` workflow builds the npm tarball and creates a GitHub Release on tag push.
5. For an npm release, run `npm publish --access public` from the checked-out tag after the GitHub Release is green. The package has zero runtime dependencies.

## Triage guide

Ask for or collect:

- DSH version, OS, profile/preset, provider and model;
- the exact failure message (the `trace_id` may be included);
- whether `compaction/*` events appear in the session log and whether pressure compaction was paused by earlier failures;
- the effective `contextWindow` and `compact` settings.

Common outcomes:

- **Message not matched:** add a narrowly scoped `extraPatterns` regex; expand defaults only after confirming it ties an input to a context bound.
- **Matched but no retry:** check whether the compaction service is mounted in the agent's preset and whether `agentPresets.serviceFor(agent, 'compaction')` resolves; call `toolResultPruner`-less profiles out.
- **Summary request itself overflows:** ensure `@deepseek-ai/dsh-compaction-tool-result-pruner` is mounted and `summaryRecovery` is enabled.
- **Still overflows after compaction:** there may be an unread tool result larger than the window or a wrong `contextWindow`; the guard deliberately does not loop.

## Security

Report vulnerabilities via the private channel in [SECURITY.md](../SECURITY.md), not a public issue. Never paste credentials or complete provider payloads containing secrets into issues; redact tokens and user data.
