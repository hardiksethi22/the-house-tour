/** Builds a same-origin ws(s):// URL, preserving the ?demo=1 sandbox flag. */
export function buildWsUrl(pathname: string, params: Record<string, string | number | undefined>): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL(`${proto}//${window.location.host}${pathname}`);
  const demoParam = new URLSearchParams(window.location.search).get('demo');
  if (demoParam === '1') {
    url.searchParams.set('demo', '1');
  }
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}
