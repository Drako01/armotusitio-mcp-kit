import * as os from 'node:os';
import * as path from 'node:path';
import { redactSecrets } from './redact.ts';

/** Bytes of summary text the model receives; the rest is cut with a visible marker. */
export const MAX_SUMMARY_BYTES = 4096;

/**
 * Control characters other than tab and new line, and the bidirectional marks and overrides that make text read
 * differently from what it contains. Neither belongs in text meant for a model or a person.
 */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

/** A pattern for `folder` that accepts either separator, and ignores case where the file system does. */
function folderPattern(folder: string, suffix: string): RegExp {
	const escaped = folder.split(/[\\/]/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
	return new RegExp(escaped + suffix, process.platform === 'win32' ? 'gi' : 'g');
}

/** Rewrites one folder in text: `<folder>/x` becomes `<prefix>x`, the folder alone becomes `alone`. A drive or `/` is left as it is. */
function folderRewriter(folder: string | undefined, prefix: string, alone: string): (text: string) => string {
	if (!folder || path.dirname(folder) === folder) { return text => text; }
	const below = folderPattern(folder, '[\\\\/]');
	const itself = folderPattern(folder, '(?![\\w.-])');
	return text => text.replace(below, prefix).replace(itself, alone);
}

/**
 * Prepares text for the client: secrets redacted, control characters removed, the project folder written as a
 * relative path and the home folder (which names the user) as `~`, then cut to `MAX_SUMMARY_BYTES`.
 */
export function outwardText(root?: string, home: string = os.homedir()): (text: string) => string {
	const project = folderRewriter(root, '', '.');
	const user = folderRewriter(home, '~/', '~');
	return text => {
		const clean = user(project(redactSecrets(String(text)).replace(/\r\n?/g, '\n').replace(CONTROL, '')));
		if (Buffer.byteLength(clean) <= MAX_SUMMARY_BYTES) { return clean; }
		return Buffer.from(clean).subarray(0, MAX_SUMMARY_BYTES - 32).toString('utf8').replace(/�+$/, '') + '\n[...output cut]';
	};
}
