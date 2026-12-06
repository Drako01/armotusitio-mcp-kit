import { Ajv, type ValidateFunction } from 'ajv';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { KIT_ERRORS, ToolError } from './errors.ts';
import { projectRoot, resolveInProject } from './paths.ts';
import { redactDeep, redactSecrets } from './redact.ts';
import { DEFAULT_TIMEOUT_MS, defineServer, type ServerDefinition, type ToolDefinition } from './tool.ts';

/** Bytes of summary text the model receives; the rest is cut with a visible marker. */
export const MAX_SUMMARY_BYTES = 4096;
/** Bytes of structured data one call may return. */
export const MAX_DATA_BYTES = 256 * 1024;

export interface ServeOptions {
	env?: NodeJS.ProcessEnv;
}

function bounded(text: string): string {
	const clean = redactSecrets(text);
	if (Buffer.byteLength(clean) <= MAX_SUMMARY_BYTES) { return clean; }
	return Buffer.from(clean).subarray(0, MAX_SUMMARY_BYTES - 32).toString('utf8').replace(/�$/, '') + '\n[...output cut]';
}

function failure(code: string, message: string): CallToolResult {
	return { isError: true, content: [{ type: 'text', text: code + ': ' + bounded(message) }], structuredContent: { error: { code, message: bounded(message) } } };
}

/** The MCP `tools/list` entry of a tool: exactly what the manifest records. */
export function listedTool(tool: ToolDefinition<never, unknown>) {
	return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema, ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}), annotations: tool.annotations };
}

/** Builds the MCP server of an extension: validated input and output, redaction, limits, timeout, cancellation and progress. */
export function createServer(definition: ServerDefinition, options: ServeOptions = {}): Server {
	defineServer(definition);
	const env = options.env ?? process.env;
	const ajv = new Ajv({ strict: true, allErrors: false });
	const validators = new Map<string, { input: ValidateFunction; output?: ValidateFunction }>();
	for (const tool of definition.tools) {
		validators.set(tool.name, { input: ajv.compile(tool.inputSchema), ...(tool.outputSchema ? { output: ajv.compile(tool.outputSchema) } : {}) });
	}
	const server = new Server({ name: 'armotusitio-' + definition.name, version: definition.version }, { capabilities: { tools: {} } });
	let root: Promise<string> | undefined;
	server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: definition.tools.map(listedTool) }));
	server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
		const tool = definition.tools.find(item => item.name === request.params.name);
		const checks = tool && validators.get(tool.name);
		if (!tool || !checks) { return failure(KIT_ERRORS.unknownTool, 'No tool named ' + request.params.name + '.'); }
		const input = request.params.arguments ?? {};
		if (!checks.input(input)) { return failure(KIT_ERRORS.invalidInput, ajv.errorsText(checks.input.errors)); }
		const timeout = AbortSignal.timeout(tool.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		const signal = AbortSignal.any([extra.signal, timeout]);
		const token = request.params._meta?.progressToken;
		try {
			const projectDirectory = await (root ??= projectRoot(env));
			const running = tool.run(input as never, {
				root: projectDirectory, signal, locale: env['ARMOTUSITIO_LOCALE'] || 'en',
				resolvePath: relative => resolveInProject(projectDirectory, relative),
				progress: async (done, total, message) => {
					if (token === undefined) { return; }
					await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: done, ...(total !== undefined ? { total } : {}), ...(message ? { message: redactSecrets(message) } : {}) } });
				}
			});
			// A tool that ignores the signal still cannot hold the call past its limit.
			const aborted = new Promise<never>((_resolve, reject) => {
				const stop = (): void => reject(timeout.aborted
					? new ToolError(KIT_ERRORS.timeout, 'The tool reached its time limit.')
					: new ToolError(KIT_ERRORS.cancelled, 'The call was cancelled.'));
				if (signal.aborted) { stop(); } else { signal.addEventListener('abort', stop, { once: true }); }
			});
			running.catch(() => undefined);
			const result = await Promise.race([running, aborted]);
			const data: Record<string, unknown> | undefined = result.data === undefined ? undefined : redactDeep(result.data as Record<string, unknown>);
			if (checks.output && data !== undefined && !checks.output(data)) { return failure(KIT_ERRORS.invalidOutput, 'The tool returned data outside its declared shape.'); }
			if (data !== undefined && Buffer.byteLength(JSON.stringify(data)) > MAX_DATA_BYTES) { return failure(KIT_ERRORS.invalidOutput, 'The tool returned more data than allowed; write a report instead.'); }
			return {
				content: [{ type: 'text', text: bounded(result.summary + (result.report ? '\nReport: ' + result.report : '')) }],
				...(data !== undefined ? { structuredContent: { ...data, ...(result.report ? { report: result.report } : {}) } } : {})
			};
		} catch (error) {
			if (error instanceof ToolError) { return failure(error.code, error.message); }
			// Unexpected failures never leak a stack trace or an absolute path to the model.
			return failure(KIT_ERRORS.failed, 'The tool failed unexpectedly.');
		}
	});
	return server;
}

/** Serves an extension's tools over stdio; this is the entry point the IDE and the terminal clients start. */
export async function serveStdio(definition: ServerDefinition, options: ServeOptions = {}): Promise<Server> {
	const server = createServer(definition, options);
	await server.connect(new StdioServerTransport());
	return server;
}
