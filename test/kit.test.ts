import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer, defineServer, defineTool, manifestDifferences, redactSecrets, resolveInProject, toolManifest, ToolError, type ServerDefinition } from '../src/index.ts';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false as const });

function sample(): ServerDefinition {
	return defineServer({
		name: 'sample', version: '1.2.3', tools: [
			defineTool<{ file: string }, { size: number }>({
				name: 'sample_read_size', description: 'Returns the size in bytes of a project file.', annotations: readOnly,
				inputSchema: object({ file: { type: 'string', maxLength: 300 } }, ['file']), outputSchema: object({ size: { type: 'integer' } }, ['size']),
				run: async ({ file }, context) => {
					await context.progress(1, 1, 'reading token=abc123');
					return { summary: 'Size of ' + file + ' with key ghp_' + 'a'.repeat(36), data: { size: (await fs.stat(await context.resolvePath(file))).size } };
				}
			}),
			defineTool<Record<string, never>, Record<string, never>>({
				name: 'sample_wait_forever', description: 'Never finishes on its own; used to test limits.', annotations: readOnly, timeoutMs: 50,
				inputSchema: object({}), run: () => new Promise(() => undefined)
			}),
			defineTool<Record<string, never>, Record<string, never>>({
				name: 'sample_fail', description: 'Fails in the two ways a tool can fail.', annotations: readOnly,
				inputSchema: object({ expected: { type: 'boolean' } }),
				run: async input => { throw (input as { expected?: boolean }).expected ? new ToolError('EXT_SAMPLE_NOT_READY', 'Run setup first.') : new Error('C:\\secret\\path exploded'); }
			}),
			defineTool<Record<string, never>, { size: number }>({
				name: 'sample_bad_output', description: 'Returns data outside its declared shape.', annotations: readOnly,
				inputSchema: object({}), outputSchema: object({ size: { type: 'integer' } }, ['size']), run: async () => ({ summary: 'x', data: { size: 'big' } as never })
			})
		]
	});
}

async function connect(definition: ServerDefinition, root: string): Promise<Client> {
	const server = createServer(definition, { env: { ARMOTUSITIO_PROJECT_ROOT: root } });
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await server.connect(serverSide);
	const client = new Client({ name: 'test', version: '1.0.0' });
	await client.connect(clientSide);
	return client;
}

test('a tool call is validated, redacted and bounded, and reports progress', async () => {
	const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-kit-')));
	try {
		await fs.writeFile(path.join(root, 'a.txt'), 'hello');
		const client = await connect(sample(), root);
		const progress: string[] = [];
		const ok = await client.callTool({ name: 'sample_read_size', arguments: { file: 'a.txt' } }, undefined, { onprogress: event => { progress.push(String(event.message)); } });
		const results = await Promise.all([
			client.callTool({ name: 'sample_read_size', arguments: { file: '../outside.txt' } }),
			client.callTool({ name: 'sample_read_size', arguments: { file: 'a.txt', extra: 1 } }),
			client.callTool({ name: 'sample_wait_forever', arguments: {} }),
			client.callTool({ name: 'sample_fail', arguments: { expected: true } }),
			client.callTool({ name: 'sample_fail', arguments: {} }),
			client.callTool({ name: 'sample_bad_output', arguments: {} }),
			client.callTool({ name: 'sample_missing', arguments: {} })
		]);
		assert.deepEqual({
			ok: { text: (ok.content as Array<{ text: string }>)[0]?.text, data: ok.structuredContent, progress },
			errors: results.map(result => (result.structuredContent as { error: { code: string } }).error.code),
			noLeak: results.every(result => !JSON.stringify(result).includes('secret'))
		}, {
			ok: { text: 'Size of a.txt with key [redacted]', data: { size: 5 }, progress: ['reading token=[redacted]'] },
			errors: ['EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_INVALID_INPUT', 'EXT_KIT_TIMEOUT', 'EXT_SAMPLE_NOT_READY', 'EXT_KIT_FAILED', 'EXT_KIT_INVALID_OUTPUT', 'EXT_KIT_UNKNOWN_TOOL'],
			noLeak: true
		});
		await client.close();
	} finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('tools/list and the manifest agree exactly; a stale manifest is reported line by line', async () => {
	const definition = sample();
	const client = await connect(definition, os.tmpdir());
	const listed = await client.listTools();
	const manifest = toolManifest(definition);
	assert.deepEqual(listed.tools.map(tool => ({ name: tool.name, annotations: tool.annotations })), manifest.tools.map(tool => ({ name: tool.name, annotations: tool.annotations })));
	const stale = structuredClone(manifest);
	stale.tools = stale.tools.filter(tool => tool.name !== 'sample_fail');
	stale.tools.push({ ...stale.tools[0]!, name: 'sample_ghost' });
	assert.deepEqual({ same: manifestDifferences(definition, manifest), stale: manifestDifferences(definition, stale) }, { same: [], stale: ['missing tool: sample_fail', 'undeclared tool: sample_ghost'] });
	await client.close();
});

test('the contract is enforced when a server is defined', () => {
	const tool = { name: 'demo_do_thing', description: 'Does one thing well.', inputSchema: object({}), annotations: readOnly, run: async () => ({ summary: '' }) };
	const broken = [
		() => defineTool({ ...tool, name: 'DoThing' }),
		() => defineTool({ ...tool, inputSchema: { type: 'object', properties: {} } as never }),
		() => defineTool({ ...tool, annotations: { readOnlyHint: true } as never }),
		() => defineTool({ ...tool, annotations: { ...readOnly, destructiveHint: true } }),
		() => defineTool({ ...tool, timeoutMs: 31 * 60_000 }),
		() => defineServer({ name: 'other', version: '1.0.0', tools: [tool] }),
		() => defineServer({ name: 'demo', version: '1.0.0', tools: [tool, tool] }),
		() => new ToolError('NOT_A_CODE', 'x')
	];
	assert.deepEqual(broken.map(attempt => { try { attempt(); return 'accepted'; } catch { return 'refused'; } }), broken.map(() => 'refused'));
});

test('paths stay inside the project, also through links, and secrets are redacted like in the IDE', async () => {
	const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-kit-paths-')));
	const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-kit-outside-')));
	try {
		await fs.mkdir(path.join(root, 'src'));
		await fs.symlink(outside, path.join(root, 'escape'), 'junction');
		const verdict = async (relative: string) => resolveInProject(root, relative).then(resolved => path.relative(root, resolved).replace(/\\/g, '/'), (error: ToolError) => error.code);
		assert.deepEqual(await Promise.all(['src/new/file.ts', 'src', '../x', '/etc/passwd', 'C:/Windows', 'escape/file', 'escape'].map(verdict)),
			['src/new/file.ts', 'src', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT']);
		assert.equal(redactSecrets('Bearer abc.def password="hunter2" https://user:pw@host/x AKIA' + 'ABCDEFGHIJKLMNOP'), 'Bearer [redacted] password="[redacted]" https://user:[redacted]@host/x [redacted]');
	} finally {
		await fs.rm(root, { recursive: true, force: true });
		await fs.rm(outside, { recursive: true, force: true });
	}
});
