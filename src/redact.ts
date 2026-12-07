/*
 * Secret redaction for everything a tool returns or logs. The rules mirror the ArmotuSitio IDE redactor
 * (`extensions/armotusitio-ide/src/native-redact.ts`); a change there is made here in the same release.
 */

const ANSI = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\](?:[^\x07\x1b]|\x1b(?!\\))*(?:\x07|\x1b\\))/g;
const BEARER = /\b(Bearer\s+)[^\s"']+/gi;
/** HTTP Basic credentials: base64 of `user:password`. */
const BASIC = /\b(Basic\s+)[A-Za-z0-9+/]{8,}={0,2}/g;
/** `key=value`, `key: value` and JSON `"key": "value"`; a quoted value stays quoted so JSON remains valid. */
const ASSIGNMENT = /(["']?(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|account[_-]?key|shared[_-]?access[_-]?key|connection[_-]?token)["']?\s*[=:]\s*)("(?:\\.|[^"\\])*(?:"|$)|'[^']*(?:'|$)|[^\s,;"'}]+)/gi;
/** Well-known credential shapes that appear without a key name. */
const TOKEN_SHAPES = /\b(?:sk-[A-Za-z0-9_-]{16,}|github_pat_[A-Za-z0-9_]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abeprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|glpat-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|ya29\.[0-9A-Za-z_-]{20,}|[sr]k_live_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_-]{50,})\b/g;
/** A JSON Web Token: three base64url parts, the first two being JSON objects (`eyJ` is `{"`). */
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g;
/** A password inside a URL's user-info part: it goes, the rest of the address stays readable. */
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*:)[^\s@/]+(?=@)/gi;
/** A whole PEM private key block, even when it was cut off before its END line. */
const PRIVATE_KEY_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

export function redactSecrets(value: string): string {
	return String(value).replace(ANSI, '').replace(BEARER, '$1[redacted]').replace(BASIC, '$1[redacted]')
		.replace(ASSIGNMENT, (_match, prefix: string, secret: string) => prefix + (secret.startsWith('"') ? '"[redacted]"' : '[redacted]'))
		.replace(TOKEN_SHAPES, '[redacted]').replace(JWT, '[redacted]').replace(URL_CREDENTIALS, '$1[redacted]').replace(PRIVATE_KEY_BLOCK, '[redacted private key]');
}

/**
 * Property names whose string value is a credential whatever it looks like (`password`, `apiKey`, `client_secret`,
 * `accessToken`...). Other `token` names such as `pageToken`, `next_page_token` or `maxTokens` are left alone: they
 * are cursors and counts, not secrets.
 */
const SECRET_NAME = '(?:password|passwd|secret|api[_-]?key|private[_-]?key|access[_-]?key|account[_-]?key|(?:access|refresh|auth|id|bearer|session|csrf)[_-]?token|credentials?|authorization|cookie)';
/** `snake_case`, `kebab-case` and lower-case names: the secret word ends the name and starts it or follows a separator. */
const SECRET_KEY = new RegExp('^token$|(?:^|[^a-z])' + SECRET_NAME + '$', 'i');
/** `camelCase` names: the secret word ends the name and starts with a capital (`clientSecret`, `githubAccessToken`). */
const SECRET_CAMEL_KEY = /[a-z0-9](?:Password|Passwd|Secret|ApiKey|PrivateKey|AccessKey|AccountKey|(?:Access|Refresh|Auth|Id|Bearer|Session|Csrf)Token|Credentials?|Authorization|Cookie)$/;

export function isSecretKey(key: string): boolean {
	return SECRET_KEY.test(key) || SECRET_CAMEL_KEY.test(key);
}

/**
 * Redacts every string inside a JSON-like value, keeping its shape. A string under a credential property name is
 * replaced whole. A value that contains itself is cut at the repetition instead of looping forever.
 */
export function redactDeep<T>(value: T): T {
	const seen = new WeakSet<object>();
	const walk = (item: unknown): unknown => {
		if (typeof item === 'string') { return redactSecrets(item); }
		if (!item || typeof item !== 'object') { return item; }
		if (seen.has(item)) { return '[circular]'; }
		seen.add(item);
		const result = Array.isArray(item)
			? item.map(walk)
			: Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, typeof entry === 'string' && entry && isSecretKey(key) ? '[redacted]' : walk(entry)]));
		seen.delete(item);
		return result;
	};
	return walk(value) as T;
}
