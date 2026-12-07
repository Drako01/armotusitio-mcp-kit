/** Stable error codes: `EXT_<EXTENSION>_<CAUSE>`, upper case. The IDE explains each one to the user in plain words. */
const CODE = /^EXT_[A-Z0-9]+_[A-Z0-9_]+$/;

/** Marks a ToolError across copies of the kit (a bundled copy and an installed one), where `instanceof` fails. */
const BRAND = Symbol.for('armotusitio.mcp-kit.ToolError');

/** A failure a tool reports on purpose: a stable code and a short message, never a stack trace or an absolute path. */
export class ToolError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		if (!CODE.test(code)) { throw new TypeError('Invalid tool error code: ' + code); }
		super(message);
		this.name = 'ToolError';
		this.code = code;
		Object.defineProperty(this, BRAND, { value: true });
	}
}

/** True for a ToolError from this or any other copy of the kit. */
export function isToolError(value: unknown): value is ToolError {
	if (value instanceof ToolError) { return true; }
	if (typeof value !== 'object' || value === null || (value as Record<symbol, unknown>)[BRAND] !== true) { return false; }
	const { code, message } = value as { code?: unknown; message?: unknown };
	return typeof code === 'string' && CODE.test(code) && typeof message === 'string';
}

/** Kit-level codes, shared by every extension. */
export const KIT_ERRORS = {
	invalidInput: 'EXT_KIT_INVALID_INPUT',
	invalidOutput: 'EXT_KIT_INVALID_OUTPUT',
	pathOutsideProject: 'EXT_KIT_PATH_OUTSIDE_PROJECT',
	projectUnavailable: 'EXT_KIT_PROJECT_UNAVAILABLE',
	timeout: 'EXT_KIT_TIMEOUT',
	cancelled: 'EXT_KIT_CANCELLED',
	busy: 'EXT_KIT_BUSY',
	unknownTool: 'EXT_KIT_UNKNOWN_TOOL',
	failed: 'EXT_KIT_FAILED'
} as const;

/** The message of anything thrown, for logs and CLI output; a non-Error value is turned into text. */
export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function isToolErrorCode(code: string): boolean {
	return CODE.test(code);
}
