# Changelog

All notable changes to this package are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package uses [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-07

### Fixed

- Tools with an `outputSchema` work with MCP clients that check structured output (Claude Code, Copilot, the MCP SDK client):
  - an error no longer sends `structuredContent.error`, which those clients rejected as data outside the schema;
  - a `report` no longer joins `structuredContent`;
  - a tool that returns no `data` fails with `EXT_KIT_INVALID_OUTPUT` instead of a protocol error in the client.
- A missing project folder is reported as `EXT_KIT_PROJECT_UNAVAILABLE` and looked for again on the next call, instead of failing every call with `EXT_KIT_FAILED`.
- `armotusitio-mcp-manifest` refuses unknown flags and extra arguments, so a mistyped `--check` no longer overwrites the manifest. A missing or unreadable manifest under `--check` is reported in one line.
- Paths stay inside a project whose root is a drive or `/`.
- Server versions must be complete semantic versions; `1.2.3garbage` was accepted.
- `engines` asks for Node.js 20.3 or later, the first release with `AbortSignal.any`.

### Added

- Every error carries `{ code, message }` in `_meta["armotusitio.com.ar/error"]`, and a report its path in `_meta["armotusitio.com.ar/report"]`. Tools without an output schema keep `structuredContent.error` and `structuredContent.report` as before.
- Error codes `EXT_KIT_PROJECT_UNAVAILABLE` and `EXT_KIT_BUSY`.
- `ServeOptions.log`: unexpected tool failures, failures of tools that kept running after their call ended, and progress that could not be sent are reported with their redacted stack. The default writes one JSON line to stderr; the client still never sees them.
- `ServeOptions.maxConcurrentCalls` (default 16): calls beyond it fail with `EXT_KIT_BUSY`. A tool that ignores its signal holds its slot until it really stops.
- Input arguments are limited to 1 MiB (`MAX_INPUT_BYTES`).
- `isToolError()` recognises a `ToolError` from another copy of the kit, where `instanceof` fails.
- `isInside()`, `isSecretKey()` and the constants `DEFAULT_MAX_CONCURRENT_CALLS`, `ERROR_META_KEY` and `REPORT_META_KEY` are exported.

### Security

- The report path is checked to stay inside the project and is sent relative to it. An absolute path inside the project is accepted and made relative.
- Text sent to the client (summaries, progress and error messages):
  - the project folder is written as a relative path and the home folder, which names the user, as `~`;
  - control characters and bidirectional overrides are removed.
- Structured data is redacted by property name too (`password`, `apiKey`, `clientSecret`, `accessToken`, `authorization`, `cookie`...), whatever the value looks like. Cursors such as `pageToken` and counts such as `maxTokens` stay readable. A value that contains itself no longer overflows the stack.
- New credential shapes are redacted: JSON Web Tokens, HTTP Basic credentials, AWS temporary keys (`ASIA`), Google OAuth tokens (`ya29.`), Stripe webhook secrets (`whsec_`), npm and PyPI tokens, Slack `xoxe-` tokens, and `passwd`, `AccountKey` and `SharedAccessKey` assignments.
- Windows device names (`CON`, `NUL`, `COM1`...) are refused as project paths.
- Schemas are compiled when the manifest is built, so the CLI never writes a manifest for a server that would refuse to start.
- The manifest is written through a temporary file and renamed, so a reader never sees half of it.

## [0.1.2] - 2026-12-06

### Fixed

- `armotusitio-mcp-manifest` accepts a CommonJS bundle, where the default export arrives nested.
- A server accepts tools with any typed output under TypeScript 6 and `exactOptionalPropertyTypes`.

## [0.1.1] - 2026-12-05

### Changed

- Full README: quick start, API reference, annotations and permissions, error codes, limits, security and compatibility.
- Releases are published from GitHub Actions with npm trusted publishing and provenance.

## [0.1.0] - 2026-12-05

### Added

- `defineTool` and `defineServer` enforce the common contract: tool names, strict object schemas, all four MCP annotations, timeouts and unique tool names.
- `createServer` and `serveStdio`:
  - validated input and output;
  - secret redaction of summaries, data and progress;
  - limits of 4 KB per summary and 256 KB per data payload;
  - timeout, cancellation and progress notifications;
  - stable `EXT_*` errors that never leak stack traces or paths.
- `resolveInProject` keeps paths inside the project, including through symbolic links and junctions.
- `toolManifest`, `writeManifest`, `manifestDifferences` and the `armotusitio-mcp-manifest` CLI, with a `--check` mode for CI.
