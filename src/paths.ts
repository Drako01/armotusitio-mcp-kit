import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { KIT_ERRORS, ToolError } from './errors.ts';

/** The project a server works on: `ARMOTUSITIO_PROJECT_ROOT` from the IDE, or the process directory. Always canonical. */
export async function projectRoot(env: NodeJS.ProcessEnv = process.env): Promise<string> {
	return fs.realpath(env['ARMOTUSITIO_PROJECT_ROOT'] || process.cwd());
}

const inside = (root: string, candidate: string): boolean => candidate === root || candidate.startsWith(root + path.sep);
const leaves = (): ToolError => new ToolError(KIT_ERRORS.pathOutsideProject, 'The path leaves the project.');

/**
 * A project-relative path resolved inside the project. Absolute paths, `..` that leaves the project and links that
 * point outside it are refused. A path that does not exist yet is checked through its nearest existing parent.
 */
export async function resolveInProject(root: string, relative: string): Promise<string> {
	if (typeof relative !== 'string' || relative.includes('\0') || path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) {
		throw new ToolError(KIT_ERRORS.pathOutsideProject, 'Use a path relative to the project.');
	}
	const target = path.resolve(root, relative);
	if (!inside(root, target)) { throw leaves(); }
	let existing = target;
	for (;;) {
		const real = await fs.realpath(existing).catch(() => undefined);
		if (real) {
			if (!inside(root, real)) { throw new ToolError(KIT_ERRORS.pathOutsideProject, 'The path points outside the project.'); }
			return existing === target ? real : path.join(real, path.relative(existing, target));
		}
		const parent = path.dirname(existing);
		if (parent === existing) { throw leaves(); }
		existing = parent;
	}
}
