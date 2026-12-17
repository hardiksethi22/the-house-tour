import type { HomelabConfig, ServerConfig } from '../shared/types.js';

/** Neutral values for the required descriptive fields of a ServerConfig fixture. */
export const SERVER_FIXTURE_DEFAULTS = {
  role: 'Test',
  mascot: 'cloud-chan',
  accent: 'sky',
  os: 'Linux',
  arch: 'x86_64',
  specs: { cores: 2, cpuModel: 'Test CPU', memoryGb: 4 },
  docker: { mode: 'none' },
} as const satisfies Partial<ServerConfig>;

export function makeServerConfig(
  overrides: Pick<ServerConfig, 'id' | 'metricsMode'> & Partial<ServerConfig>,
): ServerConfig {
  return {
    name: overrides.id,
    hostname: overrides.id,
    tailscaleIp: '127.0.0.1',
    ...SERVER_FIXTURE_DEFAULTS,
    specs: { ...SERVER_FIXTURE_DEFAULTS.specs },
    docker: { ...SERVER_FIXTURE_DEFAULTS.docker },
    ...overrides,
  };
}

export function makeHomelabConfig(overrides: Partial<HomelabConfig>): HomelabConfig {
  return {
    brand: { name: 'Test Lab', subtitle: '', defaultBackdrop: 'graphite', showMascots: false },
    integrations: {},
    servers: [],
    apps: [],
    flows: [],
    ...overrides,
  };
}
