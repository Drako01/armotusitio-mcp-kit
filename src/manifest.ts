import * as fs from 'node:fs/promises';
import { compileTools } from './schemas.ts';
import { listedTool } from './server.ts';
import { defineServer, type ServerDefinition } from './tool.ts';

/** Version of the contract between the IDE and an extension server; the IDE refuses versions it does not know. */
export const PROTOCOL = 1;

export interface ToolManifest {
	protocol: number;
	server: { name: string; version: string };
	tools: Array<ReturnType<typeof listedTool> & { timeoutMs?: number }>;
}

/**
 * The static list of tools the IDE shows without starting the server, and checks the server against. The schemas are
 * compiled like the server does, so a manifest is never written for a server that would refuse to start.
 */
export function toolManifest(definition: ServerDefinition): ToolManifest {
	defineServer(definition);
	compileTools(definition);
	return {
		protocol: PROTOCOL,
		server: { name: definition.name, version: definition.version },
		tools: definition.tools.map(tool => ({ ...listedTool(tool), ...(tool.timeoutMs !== undefined ? { timeoutMs: tool.timeoutMs } : {}) }))
	};
}

/** Writes the manifest through a temporary file, so a reader never sees half of it. */
export async function writeManifest(definition: ServerDefinition, file: string): Promise<void> {
	const temporary = file + '.' + process.pid + '.tmp';
	await fs.writeFile(temporary, JSON.stringify(toolManifest(definition), null, '\t') + '\n');
	await fs.rename(temporary, file).catch(async (error: unknown) => { await fs.rm(temporary, { force: true }); throw error; });
}

/** Differences between a written manifest and the server, one line each; empty when they match exactly. */
export function manifestDifferences(definition: ServerDefinition, written: unknown): string[] {
	const expected = toolManifest(definition);
	if (!written || typeof written !== 'object' || Array.isArray(written)) { return ['the manifest is not a JSON object']; }
	const actual = written as Partial<Record<keyof ToolManifest, unknown>>;
	const differences: string[] = [];
	if (actual.protocol !== expected.protocol) { differences.push('protocol: expected ' + expected.protocol + ', found ' + JSON.stringify(actual.protocol)); }
	if (JSON.stringify(actual.server) !== JSON.stringify(expected.server)) { differences.push('server: expected ' + JSON.stringify(expected.server) + ', found ' + JSON.stringify(actual.server)); }
	if (!Array.isArray(actual.tools)) { return [...differences, 'tools: expected a list']; }
	const found = new Map<string, unknown>();
	for (const tool of actual.tools as unknown[]) {
		const name = (tool as { name?: unknown } | null)?.name;
		if (typeof name !== 'string') { differences.push('tool without a name'); continue; }
		if (found.has(name)) { differences.push('duplicate tool: ' + name); }
		found.set(name, tool);
	}
	for (const tool of expected.tools) {
		const other = found.get(tool.name);
		if (!other) { differences.push('missing tool: ' + tool.name); continue; }
		if (JSON.stringify(other) !== JSON.stringify(tool)) { differences.push('changed tool: ' + tool.name); }
		found.delete(tool.name);
	}
	for (const name of found.keys()) { differences.push('undeclared tool: ' + name); }
	return differences;
}
