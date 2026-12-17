/**
 * URL scheme policy for links rendered from configuration.
 *
 * Configured URLs end up in `href` attributes and `window.open` calls in the
 * dashboard origin. Only plain web navigation is allowed so that a mistaken or
 * tampered config value (for example `javascript:` or `data:text/html`) can
 * never execute script in the dashboard, independent of the CSP.
 */

const SAFE_SCHEMES = new Set(['http:', 'https:']);
const SCRIPT_CAPABLE_SCHEME_RE = /^\s*(javascript|vbscript|data|file|blob):/i;

/** True when the value uses a scheme that can run script or read local files. */
export function hasScriptCapableScheme(raw: string): boolean {
  // Browsers ignore ASCII tab/newline inside a scheme ("java\tscript:").
  return SCRIPT_CAPABLE_SCHEME_RE.test(raw.replace(/[\t\n\r]/g, ''));
}

/**
 * Returns the URL if it is an absolute http(s) URL or a same-origin path,
 * otherwise `undefined`. Protocol-relative URLs ("//host") are accepted only
 * as http(s) because they inherit the dashboard's scheme.
 */
export function toSafeHref(raw: string | undefined | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const value = raw.trim();
  if (!value || hasScriptCapableScheme(value)) return undefined;
  if (value.startsWith('/') && !value.startsWith('/\\')) return value;
  try {
    const parsed = new URL(value);
    return SAFE_SCHEMES.has(parsed.protocol) ? value : undefined;
  } catch {
    return undefined;
  }
}
