import { describe, expect, it } from 'vitest';
import { ALLOWED_SECRET_KEYS } from '../server/secrets.js';
import { resolveContainerNetworkMode } from '../client/src/components/ContainerDetailDrawer.js';
import { WORKSPACE_NAV_GROUPS, WORKSPACE_NAV_ITEMS } from '../client/src/components/LeftNavRail.js';
import {
  INTEGRATION_SECRET_GROUPS,
  getIntegrationSecretMeta,
  getSecretKeyForInsightType,
  orderIntegrationGroupsForConfig,
} from '../client/src/utils/integrations.js';

describe('UI Navigation & Container Inspector Helpers', () => {
  it('groups WORKSPACE_NAV_ITEMS into 3 semantic sections covering all 8 workspace views', () => {
    expect(WORKSPACE_NAV_GROUPS.map((g) => g.label)).toEqual([
      'Monitor',
      'Network & Posture',
      'Infrastructure',
    ]);
    expect(WORKSPACE_NAV_GROUPS[0].items.map((i) => i.id)).toEqual(['overview', 'apps', 'flows']);
    expect(WORKSPACE_NAV_GROUPS[1].items.map((i) => i.id)).toEqual(['tailmesh', 'audit']);
    expect(WORKSPACE_NAV_GROUPS[2].items.map((i) => i.id)).toEqual([
      'servers',
      'files',
      'terminals',
    ]);

    const ids = WORKSPACE_NAV_ITEMS.map((i) => i.id);
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
  });

  it('resolveContainerNetworkMode treats HostConfig.NetworkMode accurately and guards restart policy literals', () => {
    expect(resolveContainerNetworkMode({ restartPolicy: 'host', networks: ['host'] })).toBe('host');
    expect(resolveContainerNetworkMode({ restartPolicy: 'bridge', networks: ['bridge'] })).toBe(
      'bridge',
    );
    expect(
      resolveContainerNetworkMode({ restartPolicy: 'homelab_default', networks: ['homelab_default'] }),
    ).toBe('homelab_default');
    expect(
      resolveContainerNetworkMode({ restartPolicy: undefined, networks: ['proxy', 'internal'] }),
    ).toBe('proxy, internal');
    expect(
      resolveContainerNetworkMode({ restartPolicy: 'unless-stopped', networks: ['homelab_default'] }),
    ).toBe('homelab_default');
    expect(resolveContainerNetworkMode({ restartPolicy: undefined, networks: [] })).toBe('default');
  });
});

describe('Integration Secrets Metadata Helpers', () => {
  it('maps every backend ALLOWED_SECRET_KEYS entry to a human label and service group without duplicates', () => {
    const mappedKeys = INTEGRATION_SECRET_GROUPS.flatMap((group) =>
      group.fields.map((field) => field.key),
    );

    expect(mappedKeys).toHaveLength(ALLOWED_SECRET_KEYS.length);
    expect(new Set(mappedKeys)).toEqual(new Set(ALLOWED_SECRET_KEYS));

    for (const key of ALLOWED_SECRET_KEYS) {
      const meta = getIntegrationSecretMeta(key);
      expect(meta).not.toBeNull();
      expect(meta?.field.key).toBe(key);
      expect(meta?.field.label.trim().length).toBeGreaterThan(0);
      expect(meta?.group.name.trim().length).toBeGreaterThan(0);
      expect(meta?.primaryKey).toBe(meta?.group.fields[0].key);
    }
  });

  it('resolves insightConfig.type and tailscale lookups and returns null/undefined for unmapped types', () => {
    expect(getSecretKeyForInsightType('immich')).toBe('IMMICH_API_KEY');
    expect(getSecretKeyForInsightType('jellyfin')).toBe('JELLYFIN_API_KEY');
    expect(getSecretKeyForInsightType('radarr')).toBe('RADARR_API_KEY');
    expect(getSecretKeyForInsightType('sonarr')).toBe('SONARR_API_KEY');
    expect(getSecretKeyForInsightType('prowlarr')).toBe('PROWLARR_API_KEY');
    expect(getSecretKeyForInsightType('seerr')).toBe('SEERR_API_KEY');
    expect(getSecretKeyForInsightType('beszel')).toBe('BESZEL_EMAIL');
    expect(getSecretKeyForInsightType('qbittorrent')).toBe('QBIT_USERNAME');
    expect(getSecretKeyForInsightType('uptime-kuma')).toBe('UPTIME_KUMA_SLUG');
    expect(getSecretKeyForInsightType('wud')).toBe('WUD_USERNAME');
    expect(getSecretKeyForInsightType('tailscale')).toBe('TAILSCALE_API_KEY');

    const beszelMeta = getIntegrationSecretMeta('beszel');
    expect(beszelMeta?.group.id).toBe('beszel');
    expect(beszelMeta?.group.fields.map((f) => f.key)).toEqual([
      'BESZEL_EMAIL',
      'BESZEL_PASSWORD',
    ]);

    const beszelPassMeta = getIntegrationSecretMeta('BESZEL_PASSWORD');
    expect(beszelPassMeta?.group.id).toBe('beszel');
    expect(beszelPassMeta?.field.key).toBe('BESZEL_PASSWORD');
    expect(beszelPassMeta?.primaryKey).toBe('BESZEL_EMAIL');

    for (const unmapped of ['nextcloud', 'vaultwarden', 'n8n', 'syncthing', 'dozzle', '', 'unknown']) {
      expect(getIntegrationSecretMeta(unmapped)).toBeNull();
      expect(getSecretKeyForInsightType(unmapped)).toBeUndefined();
    }
    expect(getSecretKeyForInsightType(undefined)).toBeUndefined();
  });

  it('orders configured stack services first while preserving all integration groups', () => {
    const ordered = orderIntegrationGroupsForConfig({
      apps: [
        {
          id: 'immich',
          name: 'Immich',
          description: 'Photos',
          category: 'photos',
          serverId: 'cloud',
          url: 'http://100.64.0.10:2283',
          icon: 'camera',
          accent: 'peach',
          insightConfig: { type: 'immich' },
        },
        {
          id: 'jellyfin',
          name: 'Jellyfin',
          description: 'Media',
          category: 'media',
          serverId: 'home',
          url: 'http://100.64.0.20:8096',
          icon: 'tv',
          accent: 'lavender',
          insightConfig: { type: 'jellyfin' },
        },
      ],
      integrations: {
        wudUrl: 'http://100.64.0.10:3002',
      },
      tailscale: {
        tailnetName: 'example.ts.net',
        peers: [],
        routes: [],
      },
    });

    expect(ordered).toHaveLength(INTEGRATION_SECRET_GROUPS.length);
    const activeIds = ordered.filter((entry) => entry.activeInStack).map((entry) => entry.group.id);
    const inactiveIds = ordered
      .filter((entry) => !entry.activeInStack)
      .map((entry) => entry.group.id);

    expect(activeIds).toEqual(['immich', 'jellyfin', 'wud', 'tailscale']);
    expect(ordered.slice(0, activeIds.length).map((e) => e.group.id)).toEqual(activeIds);
    expect(inactiveIds).not.toContain('immich');
    expect(inactiveIds).not.toContain('wud');
    expect(inactiveIds).not.toContain('tailscale');
  });
});
