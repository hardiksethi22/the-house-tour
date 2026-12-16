import fs from 'node:fs';
import path from 'node:path';

export interface HomelabSecrets {
  IMMICH_API_KEY?: string;
  JELLYFIN_API_KEY?: string;
  RADARR_API_KEY?: string;
  SONARR_API_KEY?: string;
  PROWLARR_API_KEY?: string;
  SEERR_API_KEY?: string;
  BESZEL_EMAIL?: string;
  BESZEL_PASSWORD?: string;
  QBIT_USERNAME?: string;
  QBIT_PASSWORD?: string;
  UPTIME_KUMA_SLUG?: string;
  WUD_USERNAME?: string;
  WUD_PASSWORD?: string;
  TAILSCALE_API_KEY?: string;
  ADGUARD_USERNAME?: string;
  ADGUARD_PASSWORD?: string;
  SYNCTHING_API_KEY?: string;
}

export const ALLOWED_SECRET_KEYS: ReadonlyArray<keyof HomelabSecrets> = [
  'IMMICH_API_KEY',
  'JELLYFIN_API_KEY',
  'RADARR_API_KEY',
  'SONARR_API_KEY',
  'PROWLARR_API_KEY',
  'SEERR_API_KEY',
  'BESZEL_EMAIL',
  'BESZEL_PASSWORD',
  'QBIT_USERNAME',
  'QBIT_PASSWORD',
  'UPTIME_KUMA_SLUG',
  'WUD_USERNAME',
  'WUD_PASSWORD',
  'TAILSCALE_API_KEY',
  'ADGUARD_USERNAME',
  'ADGUARD_PASSWORD',
  'SYNCTHING_API_KEY',
];

export function resolveSecretsPath(cwd = process.cwd()): string {
  return process.env.HOMELAB_SECRETS || path.resolve(cwd, 'config/secrets.json');
}

export function resolveSecretsOverridePath(cwd = process.cwd()): string {
  if (process.env.HOMELAB_SECRETS_OVERRIDE) {
    return process.env.HOMELAB_SECRETS_OVERRIDE;
  }
  const dataDir = path.resolve(cwd, 'data');
  if (fs.existsSync(dataDir)) {
    return path.join(dataDir, 'secrets.override.json');
  }
  return path.resolve(cwd, 'config/secrets.override.json');
}

function readSecretsRaw(filePath: string): Record<string, string | null> {
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string | null> = {};
    for (const k of ALLOWED_SECRET_KEYS) {
      if (parsed[k] === null) {
        out[k] = null;
      } else if (typeof parsed[k] === 'string' && parsed[k].trim()) {
        out[k] = parsed[k].trim();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function loadSecrets(cwd = process.cwd()): HomelabSecrets {
  const primaryPath = resolveSecretsPath(cwd);
  const overridePath = resolveSecretsOverridePath(cwd);
  const base = readSecretsRaw(primaryPath);
  const clean: HomelabSecrets = {};

  for (const k of ALLOWED_SECRET_KEYS) {
    if (typeof base[k] === 'string') {
      clean[k] = base[k];
    }
  }

  if (overridePath !== primaryPath && fs.existsSync(overridePath)) {
    const over = readSecretsRaw(overridePath);
    for (const k of ALLOWED_SECRET_KEYS) {
      if (over[k] === null) {
        delete clean[k];
      } else if (typeof over[k] === 'string') {
        clean[k] = over[k];
      }
    }
  }

  return clean;
}

function isReadOnlyFsError(err: unknown): boolean {
  const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
  return code === 'EROFS' || code === 'EACCES' || code === 'EPERM';
}

export function saveSecrets(updates: Record<string, string>, cwd = process.cwd()): HomelabSecrets {
  const primaryPath = resolveSecretsPath(cwd);
  const overridePath = resolveSecretsOverridePath(cwd);
  const current = loadSecrets(cwd);
  const next: HomelabSecrets = { ...current };

  for (const k of ALLOWED_SECRET_KEYS) {
    if (k in updates) {
      const v = updates[k]?.trim();
      if (v) next[k] = v;
      else delete next[k];
    }
  }

  try {
    fs.mkdirSync(path.dirname(primaryPath), { recursive: true });
    fs.writeFileSync(primaryPath, JSON.stringify(next, null, 2), { mode: 0o600 });
    return next;
  } catch (err) {
    if (!isReadOnlyFsError(err) || overridePath === primaryPath) {
      throw err;
    }

    // Primary secrets file is read-only (e.g. SOPS/tmpfs :ro mount); persist only changed UI keys to override store
    const baseRaw = readSecretsRaw(primaryPath);
    const overNext: Record<string, string | null> = readSecretsRaw(overridePath);
    for (const k of ALLOWED_SECRET_KEYS) {
      if (!(k in updates)) continue;
      const v = updates[k]?.trim();
      if (v) {
        overNext[k] = v;
      } else if (typeof baseRaw[k] === 'string') {
        overNext[k] = null;
      } else {
        delete overNext[k];
      }
    }
    fs.mkdirSync(path.dirname(overridePath), { recursive: true });
    fs.writeFileSync(overridePath, JSON.stringify(overNext, null, 2), { mode: 0o600 });
    return loadSecrets(cwd);
  }
}

export function getSecretValue(key: string, cwd = process.cwd()): string | undefined {
  if (process.env[key]) return process.env[key];
  const fileSecrets = loadSecrets(cwd);
  return (fileSecrets as Record<string, string | undefined>)[key];
}

export function getSecretCredentials(
  userKey: string,
  passKey: string,
  fallbackUser?: string,
  extraEnvUserKey?: string,
  extraEnvPassKey?: string,
  cwd = process.cwd(),
): { username?: string; password?: string } {
  const rawUser =
    getSecretValue(userKey, cwd) ||
    (extraEnvUserKey ? process.env[extraEnvUserKey] : undefined) ||
    fallbackUser;
  const rawPass =
    getSecretValue(passKey, cwd) ||
    (extraEnvPassKey ? process.env[extraEnvPassKey] : undefined);
  return {
    username: rawUser?.trim() || undefined,
    password: rawPass?.trim() || undefined,
  };
}

export function getBasicAuthHeader(username?: string, password?: string): Record<string, string> {
  if (!username || !password) return {};
  return {
    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  };
}

export function getConfiguredSecretKeys(cwd = process.cwd()): string[] {
  const fileSecrets = loadSecrets(cwd);
  return ALLOWED_SECRET_KEYS.filter(
    (k) => Boolean(process.env[k] || (fileSecrets as Record<string, string | undefined>)[k]),
  );
}

export function getEnvSecretKeys(): string[] {
  return ALLOWED_SECRET_KEYS.filter((k) => Boolean(process.env[k]?.trim()));
}
