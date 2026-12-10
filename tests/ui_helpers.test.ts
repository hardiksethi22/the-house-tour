import { describe, expect, it } from 'vitest';
import { resolveContainerNetworkMode } from '../client/src/components/ContainerDetailDrawer.js';
import { WORKSPACE_NAV_GROUPS, WORKSPACE_NAV_ITEMS } from '../client/src/components/LeftNavRail.js';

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
