/** Stable error codes: `EXT_<EXTENSION>_<CAUSE>`, upper case. The IDE explains each one to the user in plain words. */
const CODE = /^EXT_[A-Z0-9]+_[A-Z0-9_]+$/;

/** A failure a tool reports on purpose: a stable code and a short message, never a stack trace or an absolute path. */
export class ToolError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		if (!CODE.test(code)) { throw new TypeError('Invalid tool error code: ' + code); }
		super(message);
		this.name = 'ToolError';
		this.code = code;
	}
}

/** Kit-level codes, shared by every extension. */
export const KIT_ERRORS = {
	invalidInput: 'EXT_KIT_INVALID_INPUT',
	invalidOutput: 'EXT_KIT_INVALID_OUTPUT',
	pathOutsideProject: 'EXT_KIT_PATH_OUTSIDE_PROJECT',
	timeout: 'EXT_KIT_TIMEOUT',
	cancelled: 'EXT_KIT_CANCELLED',
	unknownTool: 'EXT_KIT_UNKNOWN_TOOL',
	failed: 'EXT_KIT_FAILED'
} as const;

export function isToolErrorCode(code: string): boolean {
	return CODE.test(code);
}
