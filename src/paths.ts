import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { KIT_ERRORS, ToolError } from './errors.ts';

/**
 * The project a server works on: `ARMOTUSITIO_PROJECT_ROOT` from the IDE, or the process directory. Always canonical.
 * Fails with `EXT_KIT_PROJECT_UNAVAILABLE` when it does not exist or is not a directory.
 */
export async function projectRoot(env: NodeJS.ProcessEnv = process.env): Promise<string> {
	const configured = env['ARMOTUSITIO_PROJECT_ROOT'] || process.cwd();
	const unavailable = (): ToolError => new ToolError(KIT_ERRORS.projectUnavailable, 'The project folder is not available.');
	const real = await fs.realpath(configured).catch(() => { throw unavailable(); });
	if (!(await fs.stat(real)).isDirectory()) { throw unavailable(); }
	return real;
}

/** True when `candidate` is `root` or below it; works for a drive or file-system root too. */
export function isInside(root: string, candidate: string): boolean {
	const relative = path.relative(root, candidate);
	return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

/** Windows device names (`CON`, `NUL`, `COM1`...) open a device, not a file, in any folder and with any extension. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\..*)?$/i;

const leaves = (): ToolError => new ToolError(KIT_ERRORS.pathOutsideProject, 'The path leaves the project.');

/**
 * A project-relative path resolved inside the project. Absolute paths, `..` that leaves the project, links that point
 * outside it and Windows device names are refused. A path that does not exist yet is checked through its nearest
 * existing parent. The check happens now: a link created later by someone else is not covered.
 */
export async function resolveInProject(root: string, relative: string, platform: NodeJS.Platform = process.platform): Promise<string> {
	if (typeof relative !== 'string' || relative.includes('\0') || path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) {
		throw new ToolError(KIT_ERRORS.pathOutsideProject, 'Use a path relative to the project.');
	}
	if (platform === 'win32' && relative.split(/[\\/]/).some(part => WINDOWS_DEVICE.test(part.replace(/[. ]+$/, '')))) {
		throw new ToolError(KIT_ERRORS.pathOutsideProject, 'The path names a device, not a file.');
	}
	const target = path.resolve(root, relative);
	if (!isInside(root, target)) { throw leaves(); }
	let existing = target;
	for (;;) {
		const real = await fs.realpath(existing).catch(() => undefined);
		if (real) {
			if (!isInside(root, real)) { throw new ToolError(KIT_ERRORS.pathOutsideProject, 'The path points outside the project.'); }
			return existing === target ? real : path.join(real, path.relative(existing, target));
		}
		const parent = path.dirname(existing);
		if (parent === existing) { throw leaves(); }
		existing = parent;
	}
}
