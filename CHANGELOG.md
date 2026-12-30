# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.0.0] - 2026-12-30

### Added

- DSH Host plugin that recognizes context-overflow error wording missed by the built-in classifier (notably OpenCode Go's `The input is longer than the model's context length`).
- Overflow recovery through `agent/request-finish`: resolve the agent's (preset-scoped) compaction service, compact with the `context-overflow` trigger, and retry only after durable surface progress.
- Bounded per-agent retry budget with reset on a successful assistant message or idle status.
- Summary-request fallback through `compaction/summary-error`: prune oversized tool results through `toolResultPruner` when the summary request carries the same unrecognized wording.
- Configuration for custom/replacement regexes, retry cap, and disabling summary recovery.
- Locale metadata (English and Chinese), icon, package metadata with `engines.dsh`, unit tests, package check script, CI, release workflow, and maintenance/upstream feedback documentation.


[Unreleased]: https://github.com/wh-hd/dsh-context-overflow-guard/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/wh-hd/dsh-context-overflow-guard/releases/tag/v1.0.0
