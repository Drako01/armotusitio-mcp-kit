/** JSON Schema of an object: tools take and return objects, with no properties beyond the declared ones. */
export interface ObjectSchema {
	type: 'object';
	properties: Record<string, unknown>;
	required?: string[];
	additionalProperties: false;
	[keyword: string]: unknown;
}

/** Every tool says what it touches; the IDE decides permissions from these, so none may be left out. */
export interface ToolAnnotations {
	/** Only reads: runs without asking. */
	readOnlyHint: boolean;
	/** Deletes or overwrites something that cannot be recovered from the project. */
	destructiveHint: boolean;
	/** Calling it twice with the same input has the same effect as once. */
	idempotentHint: boolean;
	/** Reaches outside the computer (a server, a device, a cloud service). */
	openWorldHint: boolean;
	title?: string;
}

/** What a running tool can use: the project, cancellation, progress and paths kept inside the project. */
export interface ToolContext {
	readonly root: string;
	readonly signal: AbortSignal;
	/** IDE display language (`es`, `en`, `pt-br`...), for any text meant for the person. */
	readonly locale: string;
	progress(done: number, total?: number, message?: string): Promise<void>;
	resolvePath(relative: string): Promise<string>;
}

export interface ToolResult<Output = Record<string, unknown>> {
	/** Short text for the model, at most 4 KB once redacted; longer text is cut with a visible marker. */
	summary: string;
	/** Structured result, validated against `outputSchema` when the tool declares one. */
	data?: Output;
	/** Project-relative path of a full report the tool wrote, when there is one. */
	report?: string;
}

export interface ToolDefinition<Input = Record<string, unknown>, Output = Record<string, unknown>> {
	/** `<extension>_<verb>_<object>`, snake_case, starting with the server name. */
	name: string;
	/** One sentence in English: what it does and what it returns. */
	description: string;
	inputSchema: ObjectSchema;
	outputSchema?: ObjectSchema;
	annotations: ToolAnnotations;
	/** Upper bound for one call; the call is cancelled when it is reached. Default 120 s, at most 30 min. */
	timeoutMs?: number;
	run(input: Input, context: ToolContext): Promise<ToolResult<Output>>;
}

export interface ServerDefinition {
	/** The extension's short name, lower case (`probato`, `saturivo`); every tool name starts with it. */
	name: string;
	version: string;
	tools: readonly ToolDefinition<never, unknown>[];
}

const SERVER_NAME = /^[a-z][a-z0-9]*$/;
const TOOL_NAME = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
/** Semantic Versioning 2.0.0, with optional pre-release and build parts. */
const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const ANNOTATIONS =['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const;
export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_TIMEOUT_MS = 30 * 60_000;

function checkObjectSchema(owner: string, schema: ObjectSchema | undefined): void {
	if (schema === undefined) { return; }
	if (schema.type !== 'object' || schema.additionalProperties !== false || typeof schema.properties !== 'object') {
		throw new TypeError(owner + ': schemas must be objects with additionalProperties: false');
	}
}

/** Checks a tool against the common contract; the error says which rule it breaks. */
export function defineTool<Input, Output>(tool: ToolDefinition<Input, Output>): ToolDefinition<Input, Output> {
	if (!TOOL_NAME.test(tool.name)) { throw new TypeError('Tool name must be snake_case <extension>_<verb>_<object>: ' + tool.name); }
	if (typeof tool.run !== 'function') { throw new TypeError(tool.name + ': run must be a function'); }
	if (typeof tool.description !== 'string' || tool.description.length < 10 || tool.description.length > 1024) { throw new TypeError(tool.name + ': description must be 10 to 1024 characters'); }
	checkObjectSchema(tool.name + ' input', tool.inputSchema);
	checkObjectSchema(tool.name + ' output', tool.outputSchema);
	for (const key of ANNOTATIONS) {
		if (typeof tool.annotations?.[key] !== 'boolean') { throw new TypeError(tool.name + ': annotation ' + key + ' is required'); }
	}
	if (tool.annotations.readOnlyHint && tool.annotations.destructiveHint) { throw new TypeError(tool.name + ': a read-only tool cannot be destructive'); }
	if (tool.timeoutMs !== undefined && (!Number.isInteger(tool.timeoutMs) || tool.timeoutMs < 1 || tool.timeoutMs > MAX_TIMEOUT_MS)) { throw new TypeError(tool.name + ': timeoutMs must be 1 ms to 30 min'); }
	return tool;
}

/** Checks a whole server: its name, unique tool names and that each tool belongs to it. */
export function defineServer(server: ServerDefinition): ServerDefinition {
	if (!SERVER_NAME.test(server.name)) { throw new TypeError('Server name must be lower case letters and digits: ' + server.name); }
	if (typeof server.version !== 'string' || !SEMVER.test(server.version)) { throw new TypeError('Server version must be semantic: ' + server.version); }
	if (!Array.isArray(server.tools)) { throw new TypeError(server.name + ': tools must be an array'); }
	const names = new Set<string>();
	for (const tool of server.tools) {
		defineTool(tool);
		if (!tool.name.startsWith(server.name + '_')) { throw new TypeError(tool.name + ': tool names must start with ' + server.name + '_'); }
		if (names.has(tool.name)) { throw new TypeError('Duplicate tool name: ' + tool.name); }
		names.add(tool.name);
	}
	return server;
}
