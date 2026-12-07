import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
	createServer, defineServer, defineTool, ERROR_META_KEY, isInside, isToolError, manifestDifferences, MAX_INPUT_BYTES, redactDeep, redactSecrets,
	REPORT_META_KEY, resolveInProject, toolManifest, ToolError, type LogEntry, type ServeOptions, type ServerDefinition
} from '../src/index.ts';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false as const });
type Result = Awaited<ReturnType<Client['callTool']>>;
const errorOf = (result: Result): { code: string; message: string } => (result._meta as Record<string, { code: string; message: string }>)[ERROR_META_KEY]!;
const textOf = (result: Result): string => (result.content as Array<{ text: string }>)[0]!.text;

async function temporaryFolder(prefix: string): Promise<string> {
	return fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
}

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
			}),
			defineTool<{ report: string }, { size: number }>({
				name: 'sample_write_report', description: 'Returns a report path exactly as given, with typed data.', annotations: readOnly,
				inputSchema: object({ report: { type: 'string' } }, ['report']), outputSchema: object({ size: { type: 'integer' } }, ['size']),
				run: async ({ report }, context) => ({ summary: 'Report written', data: { size: 1 }, report: report === 'ABSOLUTE' ? path.join(context.root, 'out', 'r.md') : report })
			}),
			defineTool<Record<string, never>, { size: number }>({
				name: 'sample_no_data', description: 'Declares an output schema but returns no data.', annotations: readOnly,
				inputSchema: object({}), outputSchema: object({ size: { type: 'integer' } }, ['size']), run: async () => ({ summary: 'nothing' })
			}),
			defineTool<{ text: string }, Record<string, unknown>>({
				name: 'sample_echo', description: 'Echoes text and returns loose data, to test what leaves the server.', annotations: readOnly,
				inputSchema: object({ text: { type: 'string' } }, ['text']),
				run: async ({ text }, context) => ({
					summary: text.replaceAll('<root>', context.root).replaceAll('<home>', os.homedir()),
					data: { password: 'hunter2', pageToken: 'cursor-1', clientSecret: 'x', nested: [{ apiKey: 'k', note: 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl' }] }
				})
			})
		]
	});
}

async function connect(definition: ServerDefinition, root: string, options: Omit<ServeOptions, 'env'> = {}): Promise<{ client: Client; logs: LogEntry[] }> {
	const logs: LogEntry[] = [];
	const server = createServer(definition, { log: entry => { logs.push(entry); }, ...options, env: { ARMOTUSITIO_PROJECT_ROOT: root } });
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await server.connect(serverSide);
	const client = new Client({ name: 'test', version: '1.0.0' });
	await client.connect(clientSide);
	// Real clients list the tools first, and from then on check structured output against each output schema.
	await client.listTools();
	return { client, logs };
}

test('a tool call is validated, redacted and bounded, and reports progress', async () => {
	const root = await temporaryFolder('mcp-kit-');
	try {
		await fs.writeFile(path.join(root, 'a.txt'), 'hello');
		const { client, logs } = await connect(sample(), root);
		const progress: string[] = [];
		const ok = await client.callTool({ name: 'sample_read_size', arguments: { file: 'a.txt' } }, undefined, { onprogress: event => { progress.push(String(event.message)); } });
		const results = await Promise.all([
			client.callTool({ name: 'sample_read_size', arguments: { file: '../outside.txt' } }),
			client.callTool({ name: 'sample_read_size', arguments: { file: 'a.txt', extra: 1 } }),
			client.callTool({ name: 'sample_wait_forever', arguments: {} }),
			client.callTool({ name: 'sample_fail', arguments: { expected: true } }),
			client.callTool({ name: 'sample_fail', arguments: {} }),
			client.callTool({ name: 'sample_bad_output', arguments: {} }),
			client.callTool({ name: 'sample_missing', arguments: {} }),
			client.callTool({ name: 'sample_no_data', arguments: {} }),
			client.callTool({ name: 'sample_echo', arguments: { text: 'x'.repeat(MAX_INPUT_BYTES) } })
		]);
		assert.deepEqual({
			ok: { text: textOf(ok), data: ok.structuredContent, progress },
			errors: results.map(result => errorOf(result).code),
			allFlagged: results.every(result => result.isError === true),
			noLeak: results.every(result => !JSON.stringify(result).includes('secret')),
			// Tools without an output schema keep the error in structuredContent too, as before.
			legacy: (results[3]!.structuredContent as { error: unknown }).error,
			logged: logs.map(entry => ({ event: entry.event, tool: entry.tool, message: entry.message }))
		}, {
			ok: { text: 'Size of a.txt with key [redacted]', data: { size: 5 }, progress: ['reading token=[redacted]'] },
			errors: ['EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_INVALID_INPUT', 'EXT_KIT_TIMEOUT', 'EXT_SAMPLE_NOT_READY', 'EXT_KIT_FAILED', 'EXT_KIT_INVALID_OUTPUT', 'EXT_KIT_UNKNOWN_TOOL', 'EXT_KIT_INVALID_OUTPUT', 'EXT_KIT_INVALID_INPUT'],
			allFlagged: true,
			noLeak: true,
			legacy: { code: 'EXT_SAMPLE_NOT_READY', message: 'Run setup first.' },
			logged: [{ event: 'tool-failed', tool: 'sample_fail', message: 'C:\\secret\\path exploded' }]
		});
		await client.close();
	} finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('a report is a project-relative path in _meta, and never breaks an output schema', async () => {
	const root = await temporaryFolder('mcp-kit-report-');
	try {
		const { client } = await connect(sample(), root);
		const call = (report: string) => client.callTool({ name: 'sample_write_report', arguments: { report } });
		const [relative, absolute, outside] = await Promise.all([call('out/../r.md'), call('ABSOLUTE'), call('../r.md')]);
		assert.deepEqual({
			relative: { data: relative.structuredContent, meta: relative._meta?.[REPORT_META_KEY], text: textOf(relative) },
			absolute: absolute._meta?.[REPORT_META_KEY],
			outside: errorOf(outside).code
		}, {
			relative: { data: { size: 1 }, meta: 'r.md', text: 'Report written\nReport: r.md' },
			absolute: 'out/r.md',
			outside: 'EXT_KIT_INVALID_OUTPUT'
		});
		await client.close();
	} finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('nothing private leaves the server: secrets by name and shape, control characters and local folders', async () => {
	const root = await temporaryFolder('mcp-kit-text-');
	try {
		const { client } = await connect(sample(), root);
		const echo = (text: string) => client.callTool({ name: 'sample_echo', arguments: { text } });
		const [paths, controls] = await Promise.all([echo('wrote <root>' + path.sep + 'src' + path.sep + 'a.ts in <root>; cache in <home>' + path.sep + '.cache'), echo('safe\u202Eexe.txt\x07\r\nnext')]);
		assert.deepEqual({ paths: textOf(paths), controls: textOf(controls), data: paths.structuredContent }, {
			paths: 'wrote src' + path.sep + 'a.ts in .; cache in ~/.cache',
			controls: 'safeexe.txt\nnext',
			data: { password: '[redacted]', pageToken: 'cursor-1', clientSecret: '[redacted]', nested: [{ apiKey: '[redacted]', note: 'jwt [redacted]' }] }
		});
		await client.close();
	} finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('busy, missing project and late failures are reported, not hidden', async () => {
	const root = path.join(os.tmpdir(), 'mcp-kit-missing-' + process.pid);
	let reject: (error: Error) => void = () => undefined;
	const definition = defineServer({
		name: 'slow', version: '1.0.0', tools: [defineTool<Record<string, never>, Record<string, never>>({
			name: 'slow_run_job', description: 'Ignores its signal and fails after its call has ended.', annotations: readOnly, timeoutMs: 20,
			inputSchema: object({}), run: () => new Promise((_resolve, rejectRun) => { reject = rejectRun; })
		})]
	});
	try {
		const { client, logs } = await connect(definition, root, { maxConcurrentCalls: 1 });
		const call = () => client.callTool({ name: 'slow_run_job', arguments: {} });
		// A call that fails before its tool starts gives its slot back.
		const missing = await call();
		await fs.mkdir(root);
		// Calls arriving together cannot both take the only slot while the project folder is being resolved.
		const together = await Promise.all([call(), call()]);
		// The tool ignored its signal and still runs, so it keeps the slot after its call timed out.
		const busy = await call();
		reject(new Error('disk full token=abc'));
		await new Promise(resolve => setImmediate(resolve));
		const freed = await call();
		assert.deepEqual({
			codes: [missing, ...together, busy, freed].map(result => errorOf(result).code),
			logged: logs.map(entry => ({ event: entry.event, message: entry.message }))
		}, {
			codes: ['EXT_KIT_PROJECT_UNAVAILABLE', 'EXT_KIT_TIMEOUT', 'EXT_KIT_BUSY', 'EXT_KIT_BUSY', 'EXT_KIT_TIMEOUT'],
			logged: [{ event: 'late-failure', message: 'disk full token=[redacted]' }]
		});
		await client.close();
	} finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('tools/list and the manifest agree exactly; a stale manifest is reported line by line', async () => {
	const definition = sample();
	const { client } = await connect(definition, os.tmpdir());
	const listed = await client.listTools();
	const manifest = toolManifest(definition);
	assert.deepEqual(listed.tools.map(tool => ({ name: tool.name, annotations: tool.annotations })), manifest.tools.map(tool => ({ name: tool.name, annotations: tool.annotations })));
	const stale = structuredClone(manifest);
	stale.tools = stale.tools.filter(tool => tool.name !== 'sample_fail');
	stale.tools.push({ ...stale.tools[0]!, name: 'sample_ghost' }, stale.tools[0]!);
	assert.deepEqual({
		same: manifestDifferences(definition, manifest),
		stale: manifestDifferences(definition, stale),
		broken: [null, [], { ...manifest, tools: {} }].map(written => manifestDifferences(definition, written))
	}, {
		same: [],
		stale: ['duplicate tool: sample_read_size', 'missing tool: sample_fail', 'undeclared tool: sample_ghost'],
		broken: [['the manifest is not a JSON object'], ['the manifest is not a JSON object'], ['tools: expected a list']]
	});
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
		() => defineTool({ ...tool, run: undefined as never }),
		() => defineServer({ name: 'other', version: '1.0.0', tools: [tool] }),
		() => defineServer({ name: 'demo', version: '1.0.0', tools: [tool, tool] }),
		() => defineServer({ name: 'demo', version: '1.0.0garbage', tools: [tool] }),
		() => toolManifest({ name: 'demo', version: '1.0.0', tools: [{ ...tool, inputSchema: object({ a: { type: 'strnig' } }) }] }),
		() => createServer({ name: 'demo', version: '1.0.0', tools: [tool] }, { maxConcurrentCalls: 0 }),
		() => new ToolError('NOT_A_CODE', 'x')
	];
	assert.deepEqual(broken.map(attempt => { try { attempt(); return 'accepted'; } catch { return 'refused'; } }), broken.map(() => 'refused'));
	assert.doesNotThrow(() => defineServer({ name: 'demo', version: '2.0.0-beta.1+build.5', tools: [tool] }));
});

test('a ToolError from another copy of the kit is still recognised', () => {
	const foreign = Object.assign(new Error('Not ready.'), { code: 'EXT_DEMO_NOT_READY', [Symbol.for('armotusitio.mcp-kit.ToolError')]: true });
	assert.deepEqual([new ToolError('EXT_DEMO_X', 'x'), foreign, new Error('plain'), { code: 'EXT_DEMO_X', message: 'x' }, null].map(isToolError), [true, true, false, false, false]);
});

test('paths stay inside the project, also through links, and secrets are redacted like in the IDE', async () => {
	const root = await temporaryFolder('mcp-kit-paths-');
	const outside = await temporaryFolder('mcp-kit-outside-');
	try {
		await fs.mkdir(path.join(root, 'src'));
		await fs.symlink(outside, path.join(root, 'escape'), 'junction');
		const verdict = async (relative: string, platform?: NodeJS.Platform) => resolveInProject(root, relative, platform).then(resolved => path.relative(root, resolved).replace(/\\/g, '/'), (error: ToolError) => error.code);
		assert.deepEqual(await Promise.all(['src/new/file.ts', 'src', '..foo', '../x', '/etc/passwd', 'C:/Windows', 'escape/file', 'escape'].map(relative => verdict(relative))),
			['src/new/file.ts', 'src', '..foo', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT']);
		assert.deepEqual(await Promise.all(['src/CON', 'nul.txt', 'com1 .', 'console.log'].map(relative => verdict(relative, 'win32'))),
			['EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'EXT_KIT_PATH_OUTSIDE_PROJECT', 'console.log']);
		const drive = path.parse(root).root;
		assert.deepEqual([isInside(drive, root), isInside(root, drive), isInside(root, root)], [true, false, true]);
		assert.equal(redactSecrets('Bearer abc.def password="hunter2" https://user:pw@host/x AKIA' + 'ABCDEFGHIJKLMNOP'), 'Bearer [redacted] password="[redacted]" https://user:[redacted]@host/x [redacted]');
		assert.equal(redactSecrets('Authorization: Basic dXNlcjpwYXNz npm_' + 'a'.repeat(36) + ' AccountKey=abc;EndpointSuffix=x passwd: x'), 'Authorization: Basic [redacted] [redacted] AccountKey=[redacted];EndpointSuffix=x passwd: [redacted]');
		const loop: Record<string, unknown> = { token: 'abc', next_page_token: 'p2', maxTokens: 'many', access_token: 'z' };
		loop['self'] = loop;
		assert.deepEqual(redactDeep(loop), { token: '[redacted]', next_page_token: 'p2', maxTokens: 'many', access_token: '[redacted]', self: '[circular]' });
	} finally {
		await fs.rm(root, { recursive: true, force: true });
		await fs.rm(outside, { recursive: true, force: true });
	}
});

test('the manifest CLI writes, checks and refuses a mistyped flag without touching the file', async () => {
	const folder = await temporaryFolder('mcp-kit-cli-');
	const cli = path.resolve('src/manifest-cli.ts');
	const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { cwd: folder }).then(() => 0, (error: { code: number }) => error.code);
	try {
		const kit = pathToFileURL(path.resolve('src/index.ts')).href;
		await fs.writeFile(path.join(folder, 'server.mjs'), `import { defineServer } from '${kit}';\nexport default defineServer({ name: 'demo', version: '1.0.0', tools: [] });\n`);
		const codes = {
			checkMissing: await run('server.mjs', 'tools.json', '--check'),
			write: await run('server.mjs', 'tools.json'),
			check: await run('server.mjs', 'tools.json', '--check')
		};
		await fs.writeFile(path.join(folder, 'tools.json'), '{"protocol":1}');
		const typo = await run('server.mjs', 'tools.json', '--chek');
		assert.deepEqual({ ...codes, typo, untouched: await fs.readFile(path.join(folder, 'tools.json'), 'utf8'), stale: await run('server.mjs', 'tools.json', '--check') },
			{ checkMissing: 1, write: 0, check: 0, typo: 2, untouched: '{"protocol":1}', stale: 1 });
	} finally { await fs.rm(folder, { recursive: true, force: true }); }
});
