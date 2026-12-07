#!/usr/bin/env node
/*
 * armotusitio-mcp-manifest <server module> <manifest file> [--check]
 * Writes the tool manifest of the server the module exports as default, or with --check fails when the file differs.
 * Exit codes: 0 done, 1 stale or unreadable manifest, 2 wrong usage or a module without a server definition.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { errorMessage } from './errors.ts';
import { manifestDifferences, writeManifest } from './manifest.ts';
import type { ServerDefinition } from './tool.ts';

const USAGE = 'Usage: armotusitio-mcp-manifest <server module> <manifest file> [--check]\n';

function exit(code: number, message: string): never {
	process.stderr.write(message.endsWith('\n') ? message : message + '\n');
	process.exit(code);
}

function parse(): { check: boolean; positionals: string[] } {
	try {
		// Unknown flags are refused: a mistyped `--check` must never overwrite the manifest it was meant to check.
		const { values, positionals } = parseArgs({ args: process.argv.slice(2), options: { check: { type: 'boolean' } }, allowPositionals: true, strict: true });
		return { check: values.check === true, positionals };
	} catch (error) {
		return exit(2, errorMessage(error) + '\n' + USAGE);
	}
}

const parsed = parse();
const [moduleFile, manifestFile, ...extra] = parsed.positionals;
if (!moduleFile || !manifestFile || extra.length) { exit(2, USAGE); }

type Exported = ServerDefinition & { default?: ServerDefinition };
const imported = (await import(pathToFileURL(path.resolve(moduleFile)).href) as { default?: Exported }).default;
// A CommonJS bundle (esbuild, the usual build of an extension) nests its default export one level deeper.
const definition = imported && Array.isArray(imported.tools) ? imported : imported?.default;
if (!definition || !Array.isArray(definition.tools)) { exit(2, 'The module must export its server definition as default.'); }

if (parsed.check) {
	let written: unknown;
	try {
		written = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
	} catch (error) {
		exit(1, 'Cannot read the tool manifest ' + manifestFile + ': ' + errorMessage(error));
	}
	const differences = manifestDifferences(definition, written);
	if (differences.length) { exit(1, 'The tool manifest is out of date:\n  ' + differences.join('\n  ')); }
} else {
	await writeManifest(definition, manifestFile);
}
