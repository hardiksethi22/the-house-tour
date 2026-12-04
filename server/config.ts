import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import type {
  HomelabConfig,
  SanitizedHomelabConfig,
  SanitizedServerConfig,
  ServerConfig,
} from '../shared/types.js';
import { getConfiguredSecretKeys } from './secrets.js';

export interface LoadedConfig {
  config: HomelabConfig;
  configPath: string;
  usingExampleFallback: boolean;
}

export function resolveConfigPath(cwd = process.cwd()): { path: string; isFallback: boolean } {
  const envPath = process.env.HOMELAB_CONFIG;
  if (envPath) {
    const resolved = path.resolve(cwd, envPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`HOMELAB_CONFIG file not found: ${resolved}`);
    }
    return { path: resolved, isFallback: false };
  }

  const localPath = path.resolve(cwd, 'config/homelab.yaml');
  if (fs.existsSync(localPath)) {
    return { path: localPath, isFallback: false };
  }

  const examplePath = path.resolve(cwd, 'config/homelab.example.yaml');
  if (fs.existsSync(examplePath)) {
    return { path: examplePath, isFallback: true };
  }

  throw new Error('No config/homelab.yaml or config/homelab.example.yaml found.');
}

export function loadHomelabConfig(cwd = process.cwd()): LoadedConfig {
  const { path: configPath, isFallback } = resolveConfigPath(cwd);
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = yaml.load(raw) as Partial<HomelabConfig> | null;

  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid YAML configuration in ${configPath}`);
  }
  if (!Array.isArray(parsed.servers) || parsed.servers.length === 0) {
    throw new Error(`Configuration must define at least one server in ${configPath}`);
  }

  const envDemo = process.env.HOMELAB_DEMO;
  const demoMode =
    envDemo === 'true'
      ? true
      : envDemo === 'false'
        ? false
        : Boolean(parsed.demoMode ?? isFallback);

  const config: HomelabConfig = {
    demoMode,
    pollIntervalMs: Math.max(3000, Number(parsed.pollIntervalMs) || 8000),
    brand: {
      name: parsed.brand?.name || 'sethihomelab',
      subtitle: parsed.brand?.subtitle || 'Studio Mesh Control',
      defaultBackdrop: parsed.brand?.defaultBackdrop || 'graphite',
      showMascots: parsed.brand?.showMascots ?? true,
    },
    integrations: parsed.integrations || {},
    servers: parsed.servers,
    apps: Array.isArray(parsed.apps) ? parsed.apps : [],
    flows: Array.isArray(parsed.flows) ? parsed.flows : [],
    tailscale: parsed.tailscale,
  };

  return { config, configPath, usingExampleFallback: isFallback };
}

function sanitizeServer(server: ServerConfig): SanitizedServerConfig {
  const { ssh: _ssh, docker, ...rest } = server;
  return {
    ...rest,
    sshEnabled: Boolean(server.ssh && server.ssh.enabled !== false && server.ssh.host),
    sshTarget: server.ssh?.host
      ? `${server.ssh.username}@${server.ssh.host}:${server.ssh.port ?? 22}`
      : undefined,
    dockerEnabled: docker.mode !== 'none',
  };
}

export function sanitizeConfig(
  config: HomelabConfig,
  terminalPinRequired: boolean,
  demoOverride?: boolean,
): SanitizedHomelabConfig {
  return {
    demoMode: demoOverride ?? Boolean(config.demoMode),
    terminalPinRequired,
    configuredSecretKeys: getConfiguredSecretKeys(),
    brand: config.brand,
    integrations: config.integrations,
    servers: config.servers.map(sanitizeServer),
    apps: config.apps,
    flows: config.flows,
    tailscale: config.tailscale,
  };
}
