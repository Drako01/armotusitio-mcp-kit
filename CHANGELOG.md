# Changelog

All notable changes to this package are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package uses [Semantic Versioning](https://semver.org/).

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
