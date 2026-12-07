import * as path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { errorMessage, isToolError, KIT_ERRORS, ToolError } from './errors.ts';
import { outwardText } from './output.ts';
import { isInside, projectRoot, resolveInProject } from './paths.ts';
import { redactDeep, redactSecrets } from './redact.ts';
import { compileTools } from './schemas.ts';
import { DEFAULT_TIMEOUT_MS, defineServer, type ServerDefinition, type ToolContext, type ToolDefinition } from './tool.ts';

export { MAX_SUMMARY_BYTES } from './output.ts';
/** Bytes of structured data one call may return. */
export const MAX_DATA_BYTES = 256 * 1024;
/** Bytes of JSON arguments one call may receive. */
export const MAX_INPUT_BYTES = 1024 * 1024;
/** Calls that may run at once, counting tools still running after their call timed out or was cancelled. */
export const DEFAULT_MAX_CONCURRENT_CALLS = 16;
/** `_meta` key of a failed call's `{ code, message }`, present on every error. */
export const ERROR_META_KEY = 'armotusitio.com.ar/error';
/** `_meta` key of the project-relative report path, when the tool wrote one. */
export const REPORT_META_KEY = 'armotusitio.com.ar/report';

/** Something the server reports to whoever runs it, never to the client. Text and stack are already redacted. */
export interface LogEntry {
	level: 'error' | 'warn';
	event: 'tool-failed' | 'late-failure' | 'progress-failed';
	tool: string;
	message: string;
	stack?: string;
}

export interface ServeOptions {
	env?: NodeJS.ProcessEnv;
	/** Where failures the client must not see are reported. Default: one JSON line on stderr. */
	log?: (entry: LogEntry) => void;
	/** Calls running at once; more are refused with `EXT_KIT_BUSY`. Default 16. */
	maxConcurrentCalls?: number;
}

const LOCALE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

function writeToStderr(entry: LogEntry): void {
	process.stderr.write(JSON.stringify({ source: 'armotusitio-mcp-kit', ...entry }) + '\n');
}

function logEntry(level: LogEntry['level'], event: LogEntry['event'], tool: string, error: unknown): LogEntry {
	const message = redactSecrets(errorMessage(error));
	return { level, event, tool, message, ...(error instanceof Error && error.stack ? { stack: redactSecrets(error.stack) } : {}) };
}

/**
 * A failed call: a `CODE: message` line, the error in `_meta`, and in `structuredContent` only when the tool has no
 * output schema, since clients check `structuredContent` against that schema even on errors.
 */
function failure(code: string, message: string, text: (value: string) => string, structured: boolean): CallToolResult {
	const error = { code, message: text(message) };
	return { isError: true, content: [{ type: 'text', text: code + ': ' + error.message }], ...(structured ? { structuredContent: { error } } : {}), _meta: { [ERROR_META_KEY]: error } };
}

const invalidOutput = (message: string): ToolError => new ToolError(KIT_ERRORS.invalidOutput, message);

/** The report path as the client sees it: relative to the project, with `/`. An absolute path inside the project is accepted. */
async function reportPath(root: string, report: unknown): Promise<string> {
	if (typeof report !== 'string' || !report) { throw invalidOutput('The tool returned a report that is not a path.'); }
	const absolute = path.isAbsolute(report) ? path.resolve(report) : undefined;
	const relative = absolute && isInside(root, absolute) ? path.relative(root, absolute) : report;
	const resolved = await resolveInProject(root, relative).catch(() => { throw invalidOutput('The tool returned a report outside the project.'); });
	return path.relative(root, resolved).split(path.sep).join('/') || '.';
}

/** The MCP `tools/list` entry of a tool: exactly what the manifest records. */
export function listedTool(tool: ToolDefinition<never, unknown>) {
	return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema, ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}), annotations: tool.annotations };
}

/**
 * Builds the MCP server of an extension: validated input and output, redaction, limits, timeout, cancellation,
 * progress and a bound on concurrent calls.
 */
export function createServer(definition: ServerDefinition, options: ServeOptions = {}): Server {
	defineServer(definition);
	const env = options.env ?? process.env;
	const log = options.log ?? writeToStderr;
	const maxConcurrentCalls = options.maxConcurrentCalls ?? DEFAULT_MAX_CONCURRENT_CALLS;
	if (!Number.isInteger(maxConcurrentCalls) || maxConcurrentCalls < 1) { throw new TypeError('maxConcurrentCalls must be a positive integer'); }
	const locale = LOCALE.test(env['ARMOTUSITIO_LOCALE'] ?? '') ? env['ARMOTUSITIO_LOCALE']! : 'en';
	const { ajv, validators } = compileTools(definition);
	const tools = new Map(definition.tools.map(tool => [tool.name, tool]));
	const server = new Server({ name: 'armotusitio-' + definition.name, version: definition.version }, { capabilities: { tools: {} } });
	let root: Promise<string> | undefined;
	// A project folder that was missing is looked for again on the next call, not remembered as missing.
	const resolveRoot = (): Promise<string> => (root ??= projectRoot(env).catch((error: unknown) => { root = undefined; throw error; }));
	let active = 0;

	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: definition.tools.map(listedTool) }));
	server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
		const tool = tools.get(request.params.name);
		const checks = validators.get(request.params.name);
		if (!tool || !checks) { return failure(KIT_ERRORS.unknownTool, 'No tool named ' + request.params.name + '.', outwardText(), true); }
		let text = outwardText();
		const fail = (code: string, message: string): CallToolResult => failure(code, message, text, !tool.outputSchema);
		const input = request.params.arguments ?? {};
		if (Buffer.byteLength(JSON.stringify(input)) > MAX_INPUT_BYTES) { return fail(KIT_ERRORS.invalidInput, 'The input is larger than allowed.'); }
		if (!checks.input(input)) { return fail(KIT_ERRORS.invalidInput, ajv.errorsText(checks.input.errors)); }
		if (active >= maxConcurrentCalls) { return fail(KIT_ERRORS.busy, 'Too many calls are running; try again when one finishes.'); }
		// The slot is taken before the first await, so calls arriving together cannot all pass the check.
		active++;
		let released = false;
		const release = (): void => { if (!released) { released = true; active--; } };
		let running: Promise<unknown> | undefined;

		const timeout = AbortSignal.timeout(tool.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		const signal = AbortSignal.any([extra.signal, timeout]);
		const token = request.params._meta?.progressToken;
		let settled = false;
		let abandoned = false;
		let stop: (() => void) | undefined;
		try {
			const projectDirectory = await resolveRoot();
			text = outwardText(projectDirectory);
			const context: ToolContext = {
				root: projectDirectory, signal, locale,
				resolvePath: relative => resolveInProject(projectDirectory, relative),
				progress: async (done, total, message) => {
					if (!Number.isFinite(done) || (total !== undefined && !Number.isFinite(total))) { throw new TypeError('progress needs finite numbers'); }
					// Progress belongs to a running call: after it ends, or without a token, there is nobody to tell.
					if (token === undefined || settled || signal.aborted) { return; }
					try {
						await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, ...(total !== undefined ? { total } : {}), ...(message ? { message: text(message) } : {}) } });
					} catch (error) {
						log(logEntry('warn', 'progress-failed', tool.name, error));
					}
				}
			};
			try { running = Promise.resolve(tool.run(input as never, context)); } catch (error) { running = Promise.reject(error); }
			// Once the tool runs, its slot is freed when it really stops, so tools that ignore the signal cannot pile up.
			running.then(release, release);
			running.catch((error: unknown) => { if (abandoned) { log(logEntry('warn', 'late-failure', tool.name, error)); } });
			// A tool that ignores the signal still cannot hold the call past its limit.
			const aborted = new Promise<never>((_resolve, reject) => {
				stop = (): void => reject(timeout.aborted
					? new ToolError(KIT_ERRORS.timeout, 'The tool reached its time limit.')
					: new ToolError(KIT_ERRORS.cancelled, 'The call was cancelled.'));
				if (signal.aborted) { stop(); } else { signal.addEventListener('abort', stop, { once: true }); }
			});
			aborted.catch(() => { abandoned = true; });
			const result = await Promise.race([running, aborted]);

			if (!result || typeof result !== 'object' || typeof (result as { summary?: unknown }).summary !== 'string') { throw invalidOutput('The tool returned no summary.'); }
			const { summary, data: raw, report: rawReport } = result as { summary: string; data?: unknown; report?: unknown };
			if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw))) { throw invalidOutput('The tool returned data that is not an object.'); }
			if (raw === undefined && checks.output) { throw invalidOutput('The tool declares an output schema but returned no data.'); }
			const report = rawReport === undefined ? undefined : await reportPath(projectDirectory, rawReport);
			const data = raw === undefined ? undefined : redactDeep(raw as Record<string, unknown>);
			if (checks.output && data !== undefined && !checks.output(data)) { throw invalidOutput('The tool returned data outside its declared shape.'); }
			if (data !== undefined && Buffer.byteLength(JSON.stringify(data)) > MAX_DATA_BYTES) { throw invalidOutput('The tool returned more data than allowed; write a report instead.'); }
			// With an output schema, `structuredContent` is exactly the declared data; the report travels in `_meta`.
			const addReport = data !== undefined && report !== undefined && !checks.output;
			const structured = addReport ? { ...data, report } : data;
			return {
				content: [{ type: 'text', text: text(summary + (report ? '\nReport: ' + report : '')) }],
				...(structured !== undefined ? { structuredContent: structured } : {}),
				...(report !== undefined ? { _meta: { [REPORT_META_KEY]: report } } : {})
			};
		} catch (error) {
			if (isToolError(error)) { return fail(error.code, error.message); }
			// Unexpected failures never leak a stack trace or an absolute path to the model; whoever runs the server sees them.
			log(logEntry('error', 'tool-failed', tool.name, error));
			return fail(KIT_ERRORS.failed, 'The tool failed unexpectedly.');
		} finally {
			settled = true;
			if (stop) { signal.removeEventListener('abort', stop); }
			// A call that failed before its tool started gives its slot back now.
			if (!running) { release(); }
		}
	});
	return server;
}

/**
 * Serves an extension's tools over stdio; this is the entry point the IDE and the terminal clients start. A missing
 * project folder stops it before it connects, instead of failing every call.
 */
export async function serveStdio(definition: ServerDefinition, options: ServeOptions = {}): Promise<Server> {
	await projectRoot(options.env ?? process.env);
	const server = createServer(definition, options);
	await server.connect(new StdioServerTransport());
	return server;
}
