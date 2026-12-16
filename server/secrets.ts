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

export function loadSecrets(cwd = process.cwd()): HomelabSecrets {
  const filePath = resolveSecretsPath(cwd);
  if (!fs.existsSync(filePath)) return {};
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: HomelabSecrets = {};
    for (const k of ALLOWED_SECRET_KEYS) {
      if (typeof parsed[k] === 'string' && parsed[k].trim()) {
        clean[k] = parsed[k].trim();
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveSecrets(updates: Record<string, string>, cwd = process.cwd()): HomelabSecrets {
  const filePath = resolveSecretsPath(cwd);
  const current = loadSecrets(cwd);
  const next: HomelabSecrets = { ...current };

  for (const k of ALLOWED_SECRET_KEYS) {
    if (k in updates) {
      const v = updates[k]?.trim();
      if (v) next[k] = v;
      else delete next[k];
    }
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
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
