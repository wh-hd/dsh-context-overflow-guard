# Contributing

Thanks for helping keep long DSH sessions recoverable.

## Development

Requirements: Node.js 22.13 or newer. There are no runtime or development dependencies; tests use Node's built-in test runner.

```sh
node --test
node tools/check-package.mjs
npm run verify
npm pack --dry-run
```

Keep changes focused and add a test for every behaviour change. Recovery logic must use only public DSH extension points and must keep these invariants:

1. A failure already classified as `CONTEXT_WINDOW_EXCEEDED` is never handled twice.
2. A retry happens only after durable surface progress.
3. Retry counts are bounded and reset on success/idle.
4. Unrelated errors and cancellation always delegate to `next()`.

## Commits and pull requests

- Use imperative, concise commit subjects (for example, `Handle longer-than-context overflow wording`).
- Describe observed provider wording in bug reports and add it to the matcher tests when safe.
- Update `README.md`, `README.zh.md`, and `CHANGELOG.md` for user-visible changes.
- Note compatibility in `engines.dsh` and test against the running DSH version.

## Reporting issues

Use the issue templates. For security-sensitive reports follow [SECURITY.md](SECURITY.md) instead.

For the upstream DSH classifier bug, the preferred channel is DeepSeek Harness GitHub Discussions (see `CONTRIBUTING.md` in that repository); [docs/UPSTREAM_FEEDBACK.md](docs/UPSTREAM_FEEDBACK.md) records the report and current status.
