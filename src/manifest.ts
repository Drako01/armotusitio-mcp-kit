import * as fs from 'node:fs/promises';
import { listedTool } from './server.ts';
import { defineServer, type ServerDefinition } from './tool.ts';

/** Version of the contract between the IDE and an extension server; the IDE refuses versions it does not know. */
export const PROTOCOL = 1;

export interface ToolManifest {
	protocol: number;
	server: { name: string; version: string };
	tools: Array<ReturnType<typeof listedTool> & { timeoutMs?: number }>;
}

/** The static list of tools the IDE shows without starting the server, and checks the server against. */
export function toolManifest(definition: ServerDefinition): ToolManifest {
	defineServer(definition);
	return {
		protocol: PROTOCOL,
		server: { name: definition.name, version: definition.version },
		tools: definition.tools.map(tool => ({ ...listedTool(tool), ...(tool.timeoutMs !== undefined ? { timeoutMs: tool.timeoutMs } : {}) }))
	};
}

export async function writeManifest(definition: ServerDefinition, file: string): Promise<void> {
	await fs.writeFile(file, JSON.stringify(toolManifest(definition), null, '\t') + '\n');
}

/** Differences between a written manifest and the server, one line each; empty when they match exactly. */
export function manifestDifferences(definition: ServerDefinition, written: unknown): string[] {
	const expected = toolManifest(definition);
	const actual = written as Partial<ToolManifest> | undefined;
	const differences: string[] = [];
	if (actual?.protocol !== expected.protocol) { differences.push('protocol: expected ' + expected.protocol + ', found ' + actual?.protocol); }
	if (JSON.stringify(actual?.server) !== JSON.stringify(expected.server)) { differences.push('server: expected ' + JSON.stringify(expected.server)); }
	const found = new Map((actual?.tools ?? []).map(tool => [tool.name, tool]));
	for (const tool of expected.tools) {
		const other = found.get(tool.name);
		if (!other) { differences.push('missing tool: ' + tool.name); continue; }
		if (JSON.stringify(other) !== JSON.stringify(tool)) { differences.push('changed tool: ' + tool.name); }
		found.delete(tool.name);
	}
	for (const name of found.keys()) { differences.push('undeclared tool: ' + name); }
	return differences;
}
