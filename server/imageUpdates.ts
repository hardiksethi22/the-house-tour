import type { ContainerImageUpdate, ContainerInfo } from '../shared/types.js';
import { isPrivateOrTailnetIp, resolveHostAddresses } from './httpProbe.js';
import { getBasicAuthHeader, getSecretCredentials } from './secrets.js';

export interface ParsedImageRef {
  registry: string;
  repo: string;
  tag: string;
}

export function parseImageRef(image: string): ParsedImageRef | null {
  const cleaned = image.split('@')[0].trim();
  if (!cleaned || cleaned.includes('<none>')) return null;

  const lastColon = cleaned.lastIndexOf(':');
  const lastSlash = cleaned.lastIndexOf('/');
  const hasTag = lastColon > lastSlash;
  const namePart = hasTag ? cleaned.slice(0, lastColon) : cleaned;
  const tag = hasTag ? cleaned.slice(lastColon + 1) : 'latest';

  const parts = namePart.split('/');
  let registry = 'registry-1.docker.io';
  let repo: string;

  if (parts.length === 1) {
    repo = `library/${parts[0]}`;
  } else if (parts[0].includes('.') || parts[0].includes(':') || parts[0] === 'localhost') {
    registry = parts[0];
    repo = parts.slice(1).join('/');
  } else {
    repo = parts.join('/');
  }

  return { registry, repo, tag };
}

interface SemverTuple {
  prefix: string;
  major: number;
  minor: number;
  patch: number;
  raw: string;
}

function parseSemver(tag: string): SemverTuple | null {
  const m = tag.match(/^(v?)(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return {
    prefix: m[1],
    major: Number(m[2]),
    minor: Number(m[3]),
    patch: Number(m[4]),
    raw: tag,
  };
}

export function findNewerSemverTag(currentTag: string, candidateTags: string[]): string | undefined {
  const cur = parseSemver(currentTag);
  if (!cur) return undefined;

  let best: SemverTuple | null = null;
  for (const t of candidateTags) {
    const parsed = parseSemver(t);
    if (!parsed) continue;
    // Stay on same major version only when checking minor/patch upgrades, or allow newer major/minor
    const isNewer =
      parsed.major > cur.major ||
      (parsed.major === cur.major && parsed.minor > cur.minor) ||
      (parsed.major === cur.major && parsed.minor === cur.minor && parsed.patch > cur.patch);
    if (!isNewer) continue;

    if (
      !best ||
      parsed.major > best.major ||
      (parsed.major === best.major && parsed.minor > best.minor) ||
      (parsed.major === best.major && parsed.minor === best.minor && parsed.patch > best.patch)
    ) {
      best = parsed;
    }
  }
  return best?.raw;
}

const CACHE_TTL_MS = 20 * 60 * 1000;
const updateCache = new Map<string, { expiresAt: number; result: ContainerImageUpdate }>();
let wudCache: { expiresAt: number; map: Map<string, ContainerImageUpdate> } | null = null;

export function clearWudCache(): void {
  wudCache = null;
  updateCache.clear();
}

function isLinkLocalMetadataIp(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '');
  if (ip.startsWith('169.254.')) return true;
  if (ip.startsWith('fe80:')) return true;
  return ip === '100.100.100.200';
}

/**
 * Validates registry WWW-Authenticate token realms against SSRF: enforces HTTPS,
 * forbids embedded credentials, always blocks cloud metadata / link-local IPs,
 * and rejects private/tailnet/loopback targets unless they share the registry host.
 */
export async function validateRegistryTokenRealm(
  rawRealm: string,
  registryHost: string,
): Promise<URL | null> {
  let url: URL;
  try {
    url = new URL(rawRealm);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    return null;
  }
  const realmHost = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const expectedHost = registryHost.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const resolved = await resolveHostAddresses(realmHost);
  if (resolved.length === 0) return null;
  for (const addr of resolved) {
    if (isLinkLocalMetadataIp(addr.address)) return null;
    if (realmHost !== expectedHost && isPrivateOrTailnetIp(addr.address)) {
      return null;
    }
  }
  return url;
}

async function fetchRegistryToken(wwwAuth: string, registryHost: string): Promise<string | null> {
  const realm = wwwAuth.match(/realm="([^"]+)"/)?.[1];
  if (!realm) return null;
  const service = wwwAuth.match(/service="([^"]+)"/)?.[1];
  const scope = wwwAuth.match(/scope="([^"]+)"/)?.[1];
  const url = await validateRegistryTokenRealm(realm, registryHost);
  if (!url) return null;
  if (service) url.searchParams.set('service', service);
  if (scope) url.searchParams.set('scope', scope);

  const res = await fetch(url.toString(), { redirect: 'manual', signal: AbortSignal.timeout(3000) });
  if (!res.ok) return null;
  const data = (await res.json()) as { token?: string; access_token?: string };
  return data.token || data.access_token || null;
}

async function registryFetch(
  url: string,
  headers: Record<string, string>,
  cachedToken?: string | null,
): Promise<{ res: Response; token: string | null }> {
  let token = cachedToken ?? null;
  let res = await fetch(url, {
    headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(3500),
  });
  if (res.status === 401) {
    const www = res.headers.get('www-authenticate') || '';
    const registryHost = new URL(url).hostname;
    token = await fetchRegistryToken(www, registryHost);
    if (token) {
      res = await fetch(url, {
        headers: { ...headers, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(3500),
      });
    }
  }
  return { res, token };
}

async function checkSingleRegistryImage(
  image: string,
  localDigest?: string,
): Promise<ContainerImageUpdate> {
  const now = new Date().toISOString();
  const parsed = parseImageRef(image);
  if (!parsed) {
    return { status: 'unknown', currentTag: 'unknown', source: 'registry', checkedAt: now };
  }

  const accept = [
    'application/vnd.oci.image.index.v1+json',
    'application/vnd.docker.distribution.manifest.list.v2+json',
    'application/vnd.docker.distribution.manifest.v2+json',
    'application/vnd.oci.image.manifest.v1+json',
  ].join(', ');

  try {
    const manifestUrl = `https://${parsed.registry}/v2/${parsed.repo}/manifests/${encodeURIComponent(parsed.tag)}`;
    const { res, token } = await registryFetch(manifestUrl, { Accept: accept });
    if (!res.ok) {
      return {
        status: 'unknown',
        currentTag: parsed.tag,
        localDigest,
        source: 'registry',
        checkedAt: now,
      };
    }

    const remoteIndexDigest = res.headers.get('docker-content-digest') || undefined;
    const childDigests: string[] = [];
    try {
      const body = (await res.json()) as { manifests?: Array<{ digest?: string }> };
      if (Array.isArray(body.manifests)) {
        for (const m of body.manifests) {
          if (m.digest) childDigests.push(m.digest);
        }
      }
    } catch {
      // ignore non-JSON body
    }

    // Check pinned semver tags for newer releases
    const isSemver = Boolean(parseSemver(parsed.tag));
    let newerTag: string | undefined;
    if (isSemver) {
      try {
        if (parsed.registry === 'registry-1.docker.io') {
          const hubRes = await fetch(
            `https://hub.docker.com/v2/repositories/${parsed.repo}/tags?page_size=40&ordering=last_updated`,
            { signal: AbortSignal.timeout(3000) },
          );
          if (hubRes.ok) {
            const hubJson = (await hubRes.json()) as { results?: Array<{ name?: string }> };
            const tags = (hubJson.results || []).map((r) => r.name || '').filter(Boolean);
            newerTag = findNewerSemverTag(parsed.tag, tags);
          }
        } else {
          const tagsUrl = `https://${parsed.registry}/v2/${parsed.repo}/tags/list?n=100`;
          const { res: tagRes } = await registryFetch(tagsUrl, {}, token);
          if (tagRes.ok) {
            const tagJson = (await tagRes.json()) as { tags?: string[] };
            newerTag = findNewerSemverTag(parsed.tag, tagJson.tags || []);
          }
        }
      } catch {
        // Ignore tag lookup failures; digest check still applies
      }
    }

    if (newerTag) {
      return {
        status: 'update-available',
        currentTag: parsed.tag,
        latestTag: newerTag,
        localDigest,
        remoteDigest: remoteIndexDigest,
        source: 'registry',
        checkedAt: now,
      };
    }

    if (localDigest && remoteIndexDigest) {
      const matches = localDigest === remoteIndexDigest || childDigests.includes(localDigest);
      return {
        status: matches ? 'up-to-date' : 'update-available',
        currentTag: parsed.tag,
        latestTag: matches ? undefined : parsed.tag,
        localDigest,
        remoteDigest: remoteIndexDigest,
        source: 'registry',
        checkedAt: now,
      };
    }

    return {
      status: isSemver ? 'up-to-date' : 'unknown',
      currentTag: parsed.tag,
      localDigest,
      remoteDigest: remoteIndexDigest,
      source: 'registry',
      checkedAt: now,
    };
  } catch {
    return {
      status: 'unknown',
      currentTag: parsed.tag,
      localDigest,
      source: 'registry',
      checkedAt: now,
    };
  }
}

export interface WudContainerPayload {
  name?: string;
  watcher?: string;
  updateAvailable?: boolean;
  image?: { tag?: { value?: string }; digest?: { value?: string } };
  result?: { tag?: string; digest?: string };
  updateKind?: { kind?: string; localValue?: string; remoteValue?: string };
}

function isDigestRef(val?: string): boolean {
  return Boolean(val && /^sha256:[a-f0-9]{12,}$/i.test(val.trim()));
}

export function normalizeWudContainerUpdate(
  item: WudContainerPayload,
  checkedAt = new Date().toISOString(),
): ContainerImageUpdate {
  const isDigestUpdate =
    item.updateKind?.kind === 'digest' ||
    isDigestRef(item.updateKind?.localValue) ||
    isDigestRef(item.updateKind?.remoteValue);
  const tagFallback = item.image?.tag?.value || 'latest';
  const currentTag = isDigestUpdate
    ? tagFallback
    : item.updateKind?.localValue || tagFallback;
  const latestTag = item.updateAvailable
    ? isDigestUpdate
      ? item.result?.tag || tagFallback
      : item.updateKind?.remoteValue || item.result?.tag
    : undefined;

  return {
    status: item.updateAvailable ? 'update-available' : 'up-to-date',
    currentTag,
    latestTag,
    localDigest:
      item.image?.digest?.value ||
      (isDigestRef(item.updateKind?.localValue) ? item.updateKind?.localValue : undefined),
    remoteDigest:
      item.result?.digest ||
      (isDigestRef(item.updateKind?.remoteValue) ? item.updateKind?.remoteValue : undefined),
    source: 'wud',
    checkedAt,
  };
}

async function fetchWudUpdates(wudUrl?: string, force = false): Promise<Map<string, ContainerImageUpdate>> {
  const nowMs = Date.now();
  if (!force && wudCache && wudCache.expiresAt > nowMs) {
    return wudCache.map;
  }

  const map = new Map<string, ContainerImageUpdate>();
  if (!wudUrl) return map;

  try {
    const { username: user, password: pass } = getSecretCredentials(
      'WUD_USERNAME',
      'WUD_PASSWORD',
      undefined,
      'WUD_USER',
      'WUD_PASS',
    );
    const headers = getBasicAuthHeader(user, pass);

    const targetUrl = new URL(`${wudUrl.replace(/\/$/, '')}/api/containers`);
    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') return map;
    const res = await fetch(targetUrl, {
      headers,
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return map;

    const items = (await res.json()) as WudContainerPayload[];

    const checkedAt = new Date().toISOString();
    for (const item of items) {
      if (!item.name) continue;
      map.set(item.name.replace(/^\//, ''), normalizeWudContainerUpdate(item, checkedAt));
    }
    wudCache = { expiresAt: nowMs + CACHE_TTL_MS, map };
  } catch {
    // Fallback to OCI registry checker
  }

  return map;
}

export async function enrichContainersWithUpdates(
  containers: ContainerInfo[],
  wudUrl?: string,
  forceRefresh = false,
  options: { backgroundRegistry?: boolean } = {},
): Promise<ContainerInfo[]> {
  const wudMap = await fetchWudUpdates(wudUrl, forceRefresh);
  const nowMs = Date.now();

  // Deduplicate registry checks by (image, localDigest)
  const uniqueKeys = new Map<string, { image: string; digest?: string }>();
  for (const c of containers) {
    if (wudMap.has(c.name)) continue;
    const key = `${c.image}@@${c.imageDigest || ''}`;
    if (!uniqueKeys.has(key)) {
      uniqueKeys.set(key, { image: c.image, digest: c.imageDigest });
    }
  }

  const refreshMissingRegistry = () =>
    Promise.all(
      Array.from(uniqueKeys.entries()).map(async ([key, ref]) => {
        const cached = updateCache.get(key);
        if (!forceRefresh && cached && cached.expiresAt > nowMs) return;
        const result = await checkSingleRegistryImage(ref.image, ref.digest);
        updateCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, result });
      }),
    );

  if (options.backgroundRegistry && !forceRefresh) {
    void refreshMissingRegistry();
  } else {
    await refreshMissingRegistry();
  }

  return containers.map((c) => {
    const fromWud = wudMap.get(c.name);
    if (fromWud) return { ...c, imageUpdate: fromWud };
    const key = `${c.image}@@${c.imageDigest || ''}`;
    const fromRegistry = updateCache.get(key)?.result;
    return fromRegistry ? { ...c, imageUpdate: fromRegistry } : c;
  });
}
