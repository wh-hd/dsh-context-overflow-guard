# Security Policy

## Supported versions

The latest minor release receives security fixes.

## Reporting a vulnerability

Do not open a public issue for a vulnerability. Use GitHub's private vulnerability reporting on this repository (**Security → Report a vulnerability**), or contact the maintainers privately through the repository owner profile. Include the affected version, DSH version, reproduction steps, and impact; redact API keys, tokens, and personal conversation content.

## Threat model

`dsh-context-overflow-guard` is a Host plugin. Installing it executes its JavaScript inside the DSH profile host process, with the same privileges as DSH itself. The published package is intentionally dependency-free and performs:

- no network requests;
- no filesystem writes;
- no credential access;
- no dynamic code generation;
- only calls the DSH services named in the README.

Review the ~300-line `index.js` before installing. A configured custom regex is compiled by `RegExp`; avoid untrusted catastrophic-backtracking patterns in `patterns`/`extraPatterns`.

The plugin is not a sandbox boundary and does not change DSH's permission or approval model.
