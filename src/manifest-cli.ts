#!/usr/bin/env node
/*
 * armotusitio-mcp-manifest <server module> <manifest file> [--check]
 * Writes the tool manifest of the server the module exports as default, or with --check fails when the file differs.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { manifestDifferences, writeManifest } from './manifest.ts';
import type { ServerDefinition } from './tool.ts';

const [moduleFile, manifestFile, flag] = process.argv.slice(2);
if (!moduleFile || !manifestFile) {
	process.stderr.write('Usage: armotusitio-mcp-manifest <server module> <manifest file> [--check]\n');
	process.exit(2);
}
const loaded = await import(pathToFileURL(path.resolve(moduleFile)).href) as { default?: ServerDefinition };
if (!loaded.default) {
	process.stderr.write('The module must export its server definition as default.\n');
	process.exit(2);
}
if (flag === '--check') {
	const written: unknown = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
	const differences = manifestDifferences(loaded.default, written);
	if (differences.length) {
		process.stderr.write('The tool manifest is out of date:\n  ' + differences.join('\n  ') + '\n');
		process.exit(1);
	}
} else {
	await writeManifest(loaded.default, manifestFile);
}
