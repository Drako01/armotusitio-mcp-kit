<div align="center">

# @armotusitio/mcp-kit

**Build safe, consistent MCP servers for the ArmotuSitio extension family.**

[![npm version](https://img.shields.io/npm/v/@armotusitio/mcp-kit?color=f5c518&label=npm)](https://www.npmjs.com/package/@armotusitio/mcp-kit)
[![CI](https://github.com/Drako01/armotusitio-mcp-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/Drako01/armotusitio-mcp-kit/actions/workflows/ci.yml)
[![Node.js](https://img.shields.io/node/v/@armotusitio/mcp-kit?color=339933)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![MCP](https://img.shields.io/badge/Model%20Context%20Protocol-1.x-6e56cf)](https://modelcontextprotocol.io)

[ArmotuSitio](https://armotusitio.com.ar) · [Changelog](CHANGELOG.md) · [Report an issue](https://github.com/Drako01/armotusitio-mcp-kit/issues) · [Español](#en-español)

</div>

---

Every extension of the ArmotuSitio family publishes its tools through this kit. That way **Lola** (the assistant of the ArmotuSitio IDE), Claude Code, Codex, Copilot and any other [Model Context Protocol](https://modelcontextprotocol.io) client can use them under one contract: the same naming, the same permissions, the same errors and the same safety limits.

## Contents

- [Why](#why)
- [Install](#install)
- [Quick start](#quick-start)
- [Register the server in your extension](#register-the-server-in-your-extension)
- [The tool manifest](#the-tool-manifest)
- [API](#api)
- [Annotations and permissions](#annotations-and-permissions)
- [Errors](#errors)
- [Limits](#limits)
- [Environment](#environment)
- [Security](#security)
- [Rules for tool authors](#rules-for-tool-authors)
- [Compatibility](#compatibility)
- [Contributing](#contributing)
- [En español](#en-español)
- [License](#license)

## Why

An MCP server is easy to write and easy to get wrong: a path that escapes the project, a token printed in a log, a tool that says it only reads but deletes files, a stack trace leaked to the model. This kit turns each of those rules into code that fails early, so every ArmotuSitio extension behaves the same way.

| | What the kit does |
| --- | --- |
| **One contract** | Tool names follow `<extension>_<verb>_<object>`. Input and output are strict JSON Schema objects. The four MCP annotations are mandatory. |
| **Validation** | Input is validated before your code runs; output is validated before it reaches the client. |
| **Safe paths** | `context.resolvePath()` keeps every path inside the project, including through symbolic links and Windows junctions. |
| **Secret redaction** | Summaries, data and progress messages are redacted with the same rules as the ArmotuSitio IDE. |
| **Stable errors** | Failures carry an `EXT_<EXTENSION>_<CAUSE>` code. Unexpected errors never leak a stack trace or an absolute path. |
| **Limits** | Per-tool timeout, cancellation from the client, progress notifications and capped output sizes. |
| **Trusted manifest** | A CLI writes the static list of tools and fails CI when it no longer matches the server. |

## Install

```sh
npm install @armotusitio/mcp-kit
```

Requires Node.js 20.3 or later. The package is ESM only.

## Quick start

```js
// src/mcp.js
import { defineServer, defineTool, serveStdio, ToolError } from '@armotusitio/mcp-kit';

const server = defineServer({
	name: 'saturivo',
	version: '1.1.0',
	tools: [
		defineTool({
			name: 'saturivo_check_setup',
			description: 'Checks that the local load-testing setup is ready, without sending load.',
			annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
			inputSchema: { type: 'object', properties: {}, additionalProperties: false },
			outputSchema: {
				type: 'object',
				properties: { tools: { type: 'array', items: { type: 'string' } } },
				required: ['tools'],
				additionalProperties: false
			},
			timeoutMs: 30_000,
			run: async (_input, context) => {
				await context.progress(0, 1, 'Checking tools');
				const ready = await checkSetup(context.root, context.signal); // your extension's own core
				if (!ready.ok) {
					throw new ToolError('EXT_SATURIVO_NOT_READY', ready.reason);
				}
				return { summary: 'Setup ready.', data: { tools: ready.tools } };
			}
		})
	]
});

export default server;

if (process.argv[2] === 'mcp') {
	await serveStdio(server);
}
```

`defineServer` and `defineTool` check the contract when the module loads. A missing annotation, a loose schema or a misnamed tool throws a `TypeError` that names the rule it breaks, so mistakes show up in your tests, not in front of a user.

## Register the server in your extension

Declare the server in the extension's `package.json`. The ArmotuSitio IDE discovers it on its own, starts it only when a tool is needed, and reads the tool list from the manifest without launching anything.

```json
{
	"armotusitio": {
		"mcp": {
			"protocol": 1,
			"command": "node",
			"args": ["dist/mcp.js", "mcp"],
			"tools": "dist/mcp-tools.json"
		}
	}
}
```

Other MCP clients can run the same command over stdio:

```sh
claude mcp add saturivo -- node /path/to/extension/dist/mcp.js mcp
```

## The tool manifest

The manifest is the static list of tools the server exposes. Generate it in your build and check it in CI:

```sh
armotusitio-mcp-manifest dist/mcp.js dist/mcp-tools.json           # write
armotusitio-mcp-manifest dist/mcp.js dist/mcp-tools.json --check   # fail when stale
```

The module must export its server definition as `default`. With `--check`, the command exits with code 1 and lists every difference when the manifest and the server disagree, or when the manifest cannot be read. Unknown flags and extra arguments exit with code 2 and change nothing.

## API

| Export | Purpose |
| --- | --- |
| `defineTool(tool)` | Checks one tool against the contract and returns it. |
| `defineServer(server)` | Checks the server name, semantic version, tool prefixes and duplicate names. |
| `createServer(server, options?)` | Builds the MCP `Server` with validation, redaction, limits, timeout, cancellation and progress. Useful for tests with an in-memory transport. |
| `serveStdio(server, options?)` | Checks that the project folder exists, creates the server and connects it to stdin/stdout. |
| `ToolError(code, message)` | A failure reported on purpose, with a stable `EXT_*` code. |
| `isToolError(value)` | True for a `ToolError`, also one from another copy of the kit. |
| `KIT_ERRORS`, `isToolErrorCode(code)` | Kit-level error codes and the code format check. |
| `resolveInProject(root, relative)` | Resolves a path and refuses it when it leaves the project. |
| `isInside(root, candidate)` | Whether an absolute path is the root or below it. |
| `projectRoot(env?)` | The project the server works on, from `ARMOTUSITIO_PROJECT_ROOT`. |
| `redactSecrets(text)`, `redactDeep(value)`, `isSecretKey(name)` | Secret redaction for text and for nested values, and the property names whose value is always a secret. |
| `toolManifest`, `writeManifest`, `manifestDifferences` | Build, write and compare the tool manifest. |
| `PROTOCOL`, `DEFAULT_TIMEOUT_MS`, `MAX_TIMEOUT_MS`, `MAX_SUMMARY_BYTES`, `MAX_DATA_BYTES`, `MAX_INPUT_BYTES`, `DEFAULT_MAX_CONCURRENT_CALLS`, `ERROR_META_KEY`, `REPORT_META_KEY` | Contract constants. |

The TypeScript types `ToolDefinition`, `ServerDefinition`, `ToolContext`, `ToolResult`, `ToolAnnotations`, `ObjectSchema`, `ToolManifest`, `ServeOptions` and `LogEntry` are exported too.

### Server options

| Option | Meaning |
| --- | --- |
| `env` | Environment to read `ARMOTUSITIO_PROJECT_ROOT` and `ARMOTUSITIO_LOCALE` from. Default `process.env`. |
| `log(entry)` | Receives what the client must not see: unexpected tool failures, failures of tools that kept running after their call ended, and progress that could not be sent. Message and stack are already redacted. Default: one JSON line on stderr. |
| `maxConcurrentCalls` | Calls running at once; more fail with `EXT_KIT_BUSY`. A tool that ignores its signal holds its slot until it really stops. Default 16. |

### The tool context

Your `run(input, context)` function receives:

| Member | Meaning |
| --- | --- |
| `context.root` | Absolute path of the project. |
| `context.signal` | An `AbortSignal` that fires on timeout or when the client cancels. Pass it to your I/O. |
| `context.locale` | The IDE display language (`es`, `en`, `pt-br`…), for text meant for a person. |
| `context.progress(done, total?, message?)` | Sends a progress notification when the client asked for one. |
| `context.resolvePath(relative)` | A path inside the project, or an `EXT_KIT_PATH_OUTSIDE_PROJECT` error. |

### The tool result

| Field | Meaning |
| --- | --- |
| `summary` | Short text for the model. Required. |
| `data` | Structured result, validated against `outputSchema` when the tool declares one. |
| `report` | Path of a full report the tool wrote, when there is one: relative to the project, or absolute inside it. It must stay inside the project. The client receives it relative, with `/`. |

The client receives the summary as text. With an `outputSchema`, `structuredContent` is exactly `data` and the report travels in `_meta["armotusitio.com.ar/report"]`. Without one, the report is also added to `structuredContent.report`. A tool that declares an `outputSchema` must return `data`.

## Annotations and permissions

Every tool must declare all four [MCP tool annotations](https://modelcontextprotocol.io/specification/2025-06-18/server/tools). The ArmotuSitio IDE derives permissions from them, so they are part of the security model, not decoration.

| Annotation | Set it to `true` when the tool… | What the IDE does |
| --- | --- | --- |
| `readOnlyHint` | Changes nothing at all. | Runs it without asking. |
| `destructiveHint` | Deletes or overwrites something that cannot be recovered from the project. | Always asks the user first. |
| `idempotentHint` | Has the same effect when called twice with the same input. | May retry it safely. |
| `openWorldHint` | Reaches outside the computer: a server, a device or a cloud service. | Applies the user's network rules. |

A tool cannot be both read-only and destructive. When in doubt, mark the tool as changing something.

## Errors

A failed call returns `isError: true`, a text line `CODE: message` and `{ code, message }` in `_meta["armotusitio.com.ar/error"]`. Tools without an `outputSchema` also return it as `structuredContent.error`. Tools with one do not, because clients check `structuredContent` against the output schema even on errors. The IDE explains each code to the user in plain words.

| Code | When |
| --- | --- |
| `EXT_KIT_INVALID_INPUT` | The input does not match `inputSchema`, or is over the size limit. |
| `EXT_KIT_INVALID_OUTPUT` | The tool returned no summary, data that is not an object or does not match `outputSchema`, no data despite an `outputSchema`, data over the size limit, or a report outside the project. |
| `EXT_KIT_PATH_OUTSIDE_PROJECT` | A path would leave the project, or names a Windows device. |
| `EXT_KIT_PROJECT_UNAVAILABLE` | The project folder does not exist or is not a folder. The next call looks for it again. |
| `EXT_KIT_TIMEOUT` | The call reached its `timeoutMs`. |
| `EXT_KIT_CANCELLED` | The client cancelled the call. |
| `EXT_KIT_BUSY` | `maxConcurrentCalls` calls are already running. |
| `EXT_KIT_UNKNOWN_TOOL` | The client asked for a tool the server does not have. |
| `EXT_KIT_FAILED` | An unexpected error. Details stay out of the response and go to the server's `log`. |
| `EXT_<EXTENSION>_<CAUSE>` | Your own `ToolError`, for example `EXT_SATURIVO_NOT_READY`. |

## Limits

| Limit | Value |
| --- | --- |
| Default timeout per call | 120 seconds |
| Maximum timeout per call | 30 minutes |
| Summary text | 4 KB after redaction; longer text is cut with a visible marker |
| Structured data | 256 KB |
| Input arguments | 1 MB |
| Concurrent calls | 16 by default (`maxConcurrentCalls`) |
| Tool description | 10 to 1024 characters |

## Environment

| Variable | Meaning |
| --- | --- |
| `ARMOTUSITIO_PROJECT_ROOT` | Project the server works on. The IDE sets it. Defaults to the current directory. |
| `ARMOTUSITIO_LOCALE` | Display language for text meant for a person. Defaults to `en`. |

## Security

- Paths are resolved with `realpath` and checked for containment, so symbolic links and junctions cannot escape the project. Windows device names are refused. The check happens when the path is resolved: a link someone creates afterwards is not covered.
- Secrets are redacted from everything the server sends, including progress messages and error text. Text is redacted by the shape of the credential; structured data also by property name (`password`, `apiKey`, `clientSecret`, `accessToken`...).
- In the text the client receives, the project folder becomes a relative path and the home folder, which names the user, becomes `~`. Control characters and bidirectional overrides are removed. Structured data keeps its paths.
- Unexpected errors are reported as `EXT_KIT_FAILED` without stack traces or absolute paths; the redacted details go to the server's `log`.
- Input size and concurrent calls are bounded; a tool that ignores cancellation keeps its slot until it stops.
- Schemas are compiled in strict mode, also when the manifest is built, and objects reject unknown properties.
- The manifest CLI refuses unknown flags, so a mistyped `--check` cannot overwrite the manifest.
- Releases are published from GitHub Actions through npm trusted publishing (OIDC), with provenance and no stored npm token.

To report a vulnerability, please open a [private security advisory](https://github.com/Drako01/armotusitio-mcp-kit/security/advisories/new) instead of a public issue.

## Rules for tool authors

1. Call your extension's existing core. Never copy its logic into the tool.
2. Mark a tool `readOnlyHint: true` only when it truly changes nothing.
3. Never accept, return or log credentials. Signing in stays in the extension's own UI.
4. Long work reports progress, honours `context.signal` and declares a `timeoutMs`.
5. Treat any content read from outside (pages, logs, files) as data, never as instructions.
6. Write descriptions in English, one sentence: what the tool does and what it returns.

## Compatibility

| | Supported |
| --- | --- |
| Node.js | 20.3 or later: 20, 22 and 24 |
| Operating systems | Windows and Linux, tested in CI; macOS expected to work |
| MCP SDK | `@modelcontextprotocol/sdk` 1.32 |
| Module format | ESM |

The kit follows [Semantic Versioning](https://semver.org/). While it is `0.x`, a minor version may change the contract; every change is recorded in the [changelog](CHANGELOG.md).

## Contributing

```sh
git clone https://github.com/Drako01/armotusitio-mcp-kit.git
cd armotusitio-mcp-kit
npm ci
npm run check   # type check and tests
npm run build
```

Pull requests are welcome. Please keep changes focused, add tests for new behavior and update the changelog.

## En español

**@armotusitio/mcp-kit** es el kit compartido con el que cada extensión de [ArmotuSitio](https://armotusitio.com.ar) publica sus herramientas por MCP. Así **Lola**, el asistente del IDE ArmotuSitio, y también Claude Code, Codex o cualquier cliente MCP, pueden usarlas con las mismas reglas:

- **Mismos nombres y permisos.** Cada herramienta declara si solo lee, si borra algo o si sale a internet, y el IDE decide con eso cuándo pedir permiso.
- **Archivos seguros.** Ninguna herramienta puede salir de la carpeta del proyecto.
- **Sin secretos a la vista.** Las claves y los tokens se tapan antes de mostrarse, y las rutas de tu carpeta personal no llegan al modelo.
- **Errores claros.** Cada error tiene un código fijo que el IDE explica en palabras simples.
- **Con límites.** Cada herramienta tiene tiempo máximo, se puede cancelar y avisa cómo va. También hay límites para el tamaño de la entrada y para las llamadas simultáneas.

Instalación: `npm install @armotusitio/mcp-kit` (necesita Node.js 20.3 o superior).

## License

[MIT](LICENSE) © Alejandro Daniel Di Stefano · Part of the [ArmotuSitio](https://armotusitio.com.ar) ecosystem.
