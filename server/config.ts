import fs from 'node:fs';
import path from 'node:path';
import { load as loadYaml } from 'js-yaml';
import type {
  AppConfig,
  HomelabConfig,
  SanitizedHomelabConfig,
  SanitizedSecurityAuditConfig,
  SanitizedServerConfig,
  SanitizedTailscaleConfig,
  ServerConfig,
} from '../shared/types.js';
import { validateAndNormalizeConfig } from './schema.js';
import { getConfiguredSecretKeys, getEnvSecretKeys } from './secrets.js';

export interface LoadedConfig {
  config: HomelabConfig;
  configPath: string;
  usingExampleFallback: boolean;
}

export function resolveConfigPath(cwd = process.cwd()): { path: string; isFallback: boolean } {
  const envPath = process.env.CONFIG_PATH || process.env.HOMELAB_CONFIG;
  if (envPath) {
    const resolved = path.resolve(cwd, envPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Config file not found at CONFIG_PATH / HOMELAB_CONFIG: ${resolved}`);
    }
    return { path: resolved, isFallback: false };
  }

  const primaryCandidates = [
    '/app/config/config.yaml',
    path.resolve(cwd, 'config/config.yaml'),
    '/app/config/homelab.yaml',
    path.resolve(cwd, 'config/homelab.yaml'),
  ];
  for (const candidate of primaryCandidates) {
    if (fs.existsSync(candidate)) {
      return { path: candidate, isFallback: false };
    }
  }

  const exampleCandidates = [
    path.resolve(cwd, 'config/config.example.yaml'),
    path.resolve(cwd, 'config/homelab.example.yaml'),
  ];
  for (const example of exampleCandidates) {
    if (fs.existsSync(example)) {
      return { path: example, isFallback: true };
    }
  }

  throw new Error(
    'No config/config.yaml, config/homelab.yaml, or example configuration found.',
  );
}

export function isDemoEnvEnabled(): boolean | undefined {
  const raw = process.env.DEMO_MODE ?? process.env.HOMELAB_DEMO;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return undefined;
}

export function loadHomelabConfig(cwd = process.cwd()): LoadedConfig {
  const { path: configPath, isFallback } = resolveConfigPath(cwd);
  const raw = fs.readFileSync(configPath, 'utf8');
  let parsed: Partial<HomelabConfig> | null;
  try {
    parsed = loadYaml(raw) as Partial<HomelabConfig> | null;
  } catch (err) {
    // js-yaml messages include the line and column of the syntax error.
    throw new Error(`Invalid YAML in ${configPath}: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    });
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid YAML configuration in ${configPath}`);
  }

  const envDemo = isDemoEnvEnabled();
  const demoMode = envDemo !== undefined ? envDemo : Boolean(parsed.demoMode ?? isFallback);

  const config = validateAndNormalizeConfig(parsed, configPath, demoMode);
  return { config, configPath, usingExampleFallback: isFallback };
}

function sanitizeServer(server: ServerConfig): SanitizedServerConfig {
  const { ssh: _ssh, docker, ...rest } = server;
  return {
    ...rest,
    sshEnabled: Boolean(server.ssh && server.ssh.enabled !== false && server.ssh.host),
    sshUsername: server.ssh?.username,
    sshTarget: server.ssh?.host
      ? `${server.ssh.username}@${server.ssh.host}:${server.ssh.port ?? 22}`
      : undefined,
    sshJumpHost: server.ssh?.jumpHost,
    dockerEnabled: docker.mode !== 'none',
    dockerMode: docker.mode,
  };
}

function sanitizeApp(app: AppConfig): AppConfig {
  if (!app.insightConfig) return app;
  return {
    ...app,
    insightConfig: {
      type: app.insightConfig.type,
    },
  };
}

function sanitizeTailscale(tailscale?: HomelabConfig['tailscale']): SanitizedTailscaleConfig | undefined {
  if (!tailscale) return undefined;
  const { policyPath, ...rest } = tailscale;
  return {
    ...rest,
    policyConfigured: Boolean(policyPath),
  };
}

function sanitizeSecurityAudit(audit?: HomelabConfig['securityAudit']): SanitizedSecurityAuditConfig | undefined {
  if (!audit) return undefined;
  const { externalProviders, ...rest } = audit;
  return {
    ...rest,
    ...(externalProviders
      ? {
          externalProviders: {
            oci: externalProviders.oci,
            jsonReportConfigured: Boolean(externalProviders.jsonReportPath),
          },
        }
      : {}),
  };
}

export function sanitizeConfig(
  config: HomelabConfig,
  terminalPinRequired: boolean,
  demoOverride?: boolean,
  securityMeta?: {
    readOnly?: boolean;
    authMode?: 'none' | 'proxy' | 'password';
    trustedUser?: string;
  },
): SanitizedHomelabConfig {
  return {
    demoMode: demoOverride ?? Boolean(config.demoMode),
    readOnly: Boolean(securityMeta?.readOnly),
    authMode: securityMeta?.authMode ?? 'none',
    trustedUser: securityMeta?.trustedUser,
    terminalPinRequired,
    configuredSecretKeys: getConfiguredSecretKeys(),
    envSecretKeys: getEnvSecretKeys(),
    hostFsPrefix: config.hostFsPrefix,
    brand: config.brand,
    integrations: config.integrations,
    servers: config.servers.map(sanitizeServer),
    apps: config.apps.map(sanitizeApp),
    flows: config.flows,
    tailscale: sanitizeTailscale(config.tailscale),
    securityAudit: sanitizeSecurityAudit(config.securityAudit),
  };
}
