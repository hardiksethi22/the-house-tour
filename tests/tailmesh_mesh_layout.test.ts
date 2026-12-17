import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { TailmeshEdge, TailmeshPeer, TailmeshSnapshot, TailmeshZone } from '../shared/types.js';
import { loadHomelabConfig } from '../server/config.js';
import { buildDemoTailmeshSnapshot } from '../server/collectors/tailmesh/demo.js';
import {
  CARD_H,
  CARD_W,
  COL_GAP,
  HEADER_H,
  ROW_GAP,
  edgeChipText,
  isWildcardEdge,
  layoutMesh,
  samplePath,
  type MeshLayout,
  type MeshLayoutInput,
} from '../client/src/components/tailmesh/meshLayout.js';

const LABEL_HALF_H = 12;

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function cardBox(c: { x: number; y: number }, inset = 0): Box {
  return { x0: c.x + inset, y0: c.y + inset, x1: c.x + CARD_W - inset, y1: c.y + CARD_H - inset };
}

function overlaps(a: Box, b: Box): boolean {
  return Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.min(a.y1, b.y1) > Math.max(a.y0, b.y0);
}

function inside(p: { x: number; y: number }, b: Box): boolean {
  return p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1;
}

function chipBoxes(layout: MeshLayout): Array<{ id: string; box: Box }> {
  return layout.edges
    .filter((e) => e.label)
    .map((e) => ({
      id: e.id,
      box: {
        x0: e.label!.x - e.label!.halfW,
        x1: e.label!.x + e.label!.halfW,
        y0: e.label!.y - LABEL_HALF_H,
        y1: e.label!.y + LABEL_HALF_H,
      },
    }));
}

/** Every sampled point of every line stays out of cards other than its own two ends. */
function expectLinesAvoidCards(layout: MeshLayout) {
  for (const e of layout.edges) {
    const ends = new Set([e.edge.sourcePeerId, e.edge.targetPeerId]);
    for (const card of layout.cards) {
      if (ends.has(card.id)) continue;
      const box = cardBox(card, 2);
      const hit = samplePath(e.segments, 48).find((p) => inside(p, box));
      expect(hit, `${e.id} crosses ${card.id}`).toBeUndefined();
    }
  }
}

function expectChipsClear(layout: MeshLayout) {
  const chips = chipBoxes(layout);
  for (const { id, box } of chips) {
    for (const card of layout.cards) {
      expect(overlaps(box, cardBox(card)), `chip ${id} covers ${card.id}`).toBe(false);
    }
    for (const h of layout.headers) {
      const hb = { x0: h.x, y0: h.y, x1: h.x + CARD_W, y1: h.y + HEADER_H };
      expect(overlaps(box, hb), `chip ${id} covers header ${h.id}`).toBe(false);
    }
  }
  // Vertical links between stacked cards run through the row gaps where channel chips sit.
  for (const { id, box } of chips) {
    for (const e of layout.edges) {
      if (e.route !== 'stack' || e.id === id) continue;
      const hit = samplePath(e.segments, 24).find((p) => inside(p, box));
      expect(hit, `chip ${id} covers the stacked link ${e.id}`).toBeUndefined();
    }
  }
  for (let i = 0; i < chips.length; i++) {
    for (let j = i + 1; j < chips.length; j++) {
      expect(overlaps(chips[i].box, chips[j].box), `chips ${chips[i].id} and ${chips[j].id} overlap`).toBe(false);
    }
  }
}

let demo: TailmeshSnapshot;

function demoInput(overrides: Partial<MeshLayoutInput> = {}): MeshLayoutInput {
  return {
    peers: demo.peers,
    subnetZones: demo.subnetZones,
    edges: demo.edges,
    originId: demo.self?.id,
    vertical: false,
    showSubnetZones: true,
    showAclPorts: true,
    showBlocked: true,
    ...overrides,
  };
}

beforeAll(() => {
  const prev = process.env.HOMELAB_CONFIG;
  process.env.HOMELAB_CONFIG = path.resolve(process.cwd(), 'config/config.example.yaml');
  try {
    demo = buildDemoTailmeshSnapshot(loadHomelabConfig(process.cwd()).config);
  } finally {
    if (prev === undefined) delete process.env.HOMELAB_CONFIG;
    else process.env.HOMELAB_CONFIG = prev;
  }
});

describe('Tailmesh mesh layout', () => {
  it('places every card on an even, top-aligned grid with subnets under their router', () => {
    const layout = layoutMesh(demoInput());
    const colStep = CARD_W + COL_GAP;
    const rowStep = CARD_H + ROW_GAP;
    expect(layout.cards.length).toBe(demo.peers.length + demo.subnetZones.length);
    for (const c of layout.cards) {
      expect(c.x).toBe(c.col * colStep);
      expect(c.y).toBe(c.row * rowStep);
    }
    for (let i = 0; i < layout.cards.length; i++) {
      for (let j = i + 1; j < layout.cards.length; j++) {
        expect(overlaps(cardBox(layout.cards[i]), cardBox(layout.cards[j]))).toBe(false);
      }
    }
    for (const zone of demo.subnetZones) {
      const subnet = layout.cards.find((c) => c.subnet?.id === zone.id)!;
      const router = layout.cards.find((c) => c.id === zone.routerPeerId)!;
      expect(subnet.col).toBe(router.col);
      expect(subnet.row).toBeGreaterThan(router.row);
    }
    // Headers sit above the first row of their column, never on a card.
    for (const h of layout.headers) {
      expect(h.y + HEADER_H).toBeLessThanOrEqual(0);
    }
  });

  it('routes every line through the gaps, never across another card', () => {
    expectLinesAvoidCards(layoutMesh(demoInput()));
    expectLinesAvoidCards(layoutMesh(demoInput({ vertical: true })));
  });

  it('keeps port chips off cards, headers and each other', () => {
    expectChipsClear(layoutMesh(demoInput()));
    expectChipsClear(layoutMesh(demoInput({ vertical: true })));
  });

  it('hides chips for allow-everything links until they are traced', () => {
    const layout = layoutMesh(demoInput());
    const wildcard = layout.edges.filter((e) => isWildcardEdge(e.edge));
    expect(wildcard.length).toBeGreaterThan(0);
    expect(wildcard.every((e) => !e.label)).toBe(true);
    // Specific port grants and blocked boundaries are labelled up front.
    const specific = layout.edges.filter((e) => e.edge.kind === 'policy' && !isWildcardEdge(e.edge));
    expect(specific.some((e) => e.label)).toBe(true);
    const blocked = layout.edges.filter((e) => e.edge.kind === 'isolation-blocked');
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked.every((e) => e.label)).toBe(true);

    const traced = layoutMesh(demoInput({ focusPeerId: demo.self?.id }));
    const fromOrigin = traced.edges.filter((e) => !e.dimmed && isWildcardEdge(e.edge));
    expect(fromOrigin.length).toBeGreaterThan(0);
    expect(fromOrigin.every((e) => e.label)).toBe(true);
  });

  it('drops ACL port chips when ACL Ports is off, but keeps blocked boundaries labelled', () => {
    const layout = layoutMesh(demoInput({ showAclPorts: false }));
    expect(layout.edges.filter((e) => e.edge.kind === 'policy').every((e) => !e.label)).toBe(true);
    expect(layout.edges.filter((e) => e.edge.kind === 'isolation-blocked').every((e) => e.label)).toBe(true);
  });

  it('honours the Zones and Blocked toggles', () => {
    const noZones = layoutMesh(demoInput({ showSubnetZones: false }));
    expect(noZones.cards.some((c) => c.subnet)).toBe(false);
    expect(noZones.edges.some((e) => e.edge.kind === 'subnet')).toBe(false);
    const noBlocked = layoutMesh(demoInput({ showBlocked: false }));
    expect(noBlocked.edges.some((e) => e.edge.kind === 'isolation-blocked')).toBe(false);
  });

  it('tracing a link dims everything else without resizing the drawing', () => {
    const base = layoutMesh(demoInput());
    const target = demo.edges.find((e) => e.kind === 'policy' && !isWildcardEdge(e))!;
    const traced = layoutMesh(demoInput({ focusEdgeId: target.id }));
    expect(traced.bounds).toEqual(base.bounds);
    expect(traced.edges.filter((e) => !e.dimmed).map((e) => e.id)).toEqual([target.id]);
    const lit = traced.cards.filter((c) => !traced.dimmedCardIds.has(c.id)).map((c) => c.id).sort();
    expect(lit).toEqual([target.sourcePeerId, target.targetPeerId].sort());
    // Only the traced link keeps a chip, so nothing competes with it.
    expect(traced.edges.filter((e) => e.label).map((e) => e.id)).toEqual([target.id]);
  });

  it('tracing a device keeps its links lit and the canvas size stable', () => {
    const peer = demo.peers.find((p) => p.connectionType !== 'self' && p.online)!;
    const base = layoutMesh(demoInput());
    const traced = layoutMesh(demoInput({ focusPeerId: peer.id }));
    expect(traced.bounds).toEqual(base.bounds);
    for (const e of traced.edges) {
      const touches = e.edge.sourcePeerId === peer.id || e.edge.targetPeerId === peer.id;
      expect(e.dimmed).toBe(!touches);
    }
    expect(traced.dimmedCardIds.has(peer.id)).toBe(false);
  });

  it('stacks zones into a single column on phones', () => {
    const layout = layoutMesh(demoInput({ vertical: true }));
    expect(layout.cards.every((c) => c.x === 0)).toBe(true);
    const ordered = [...layout.cards].sort((a, b) => a.seq - b.seq);
    for (let i = 1; i < ordered.length; i++) {
      expect(ordered[i].y).toBeGreaterThanOrEqual(ordered[i - 1].y + CARD_H);
    }
  });

  it('is deterministic', () => {
    const a = layoutMesh(demoInput());
    const b = layoutMesh(demoInput());
    expect(b.edges.map((e) => e.path)).toEqual(a.edges.map((e) => e.path));
    expect(b.edges.map((e) => e.label)).toEqual(a.edges.map((e) => e.label));
  });

  it('shortens blocked and long port chips but keeps the full text available', () => {
    const blocked = demo.edges.find((e) => e.kind === 'isolation-blocked' && /\(/.test(e.label));
    if (blocked) {
      expect(edgeChipText(blocked)).not.toMatch(/^Blocked/i);
      expect(edgeChipText(blocked)).not.toMatch(/[()]/);
    }
    const long = { ...demo.edges[0], kind: 'policy', label: ':443, :3100, :8080, :9090' } as TailmeshEdge;
    expect(edgeChipText(long)).toBe(':443, :3100 +2');
  });

  it('keeps lines and chips clear on a larger, busier tailnet', () => {
    const template = demo.peers.find((p) => p.connectionType !== 'self')!;
    const zones: TailmeshZone[] = ['admin', 'cloud-edge', 'homeserver'];
    const counts = [3, 5, 4];
    const peers: TailmeshPeer[] = [];
    zones.forEach((zone, zi) => {
      for (let i = 0; i < counts[zi]; i++) {
        const id = `${zone}-${i}`;
        peers.push({ ...template, id, nodeId: id, hostName: id, zone, online: (i + zi) % 4 !== 3, tags: [] });
      }
    });
    const edges: TailmeshEdge[] = [];
    // Deterministic pseudo-random links: same-zone, adjacent-zone and long jumps.
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (const s of peers) {
      for (const t of peers) {
        if (s.id === t.id || next() > 0.22) continue;
        const ports = [':22', ':443', ':8080', ':9090'].slice(0, 1 + Math.floor(next() * 4)).join(', ');
        const blocked = next() < 0.15;
        edges.push({
          ...demo.edges.find((e) => e.kind === 'policy')!,
          id: `${s.id}->${t.id}`,
          sourcePeerId: s.id,
          targetPeerId: t.id,
          kind: blocked ? 'isolation-blocked' : 'policy',
          label: blocked ? `Blocked: ${ports}` : ports,
          fullAccess: false,
          conditional: false,
        });
      }
    }
    expect(edges.length).toBeGreaterThan(20);
    const input: MeshLayoutInput = {
      peers,
      subnetZones: [],
      edges,
      originId: peers[0].id,
      vertical: false,
      showSubnetZones: true,
      showAclPorts: true,
      showBlocked: true,
    };
    for (const vertical of [false, true]) {
      const layout = layoutMesh({ ...input, vertical });
      expect(layout.edges.length).toBe(edges.length);
      // The fixture must exercise every kind of route and put real chips down.
      // (Phones label only short same-column hops until something is traced.)
      const routes = new Set(layout.edges.map((e) => e.route));
      expect(routes.size).toBeGreaterThanOrEqual(vertical ? 2 : 4);
      expect(chipBoxes(layout).length).toBeGreaterThan(vertical ? 0 : 10);
      expectLinesAvoidCards(layout);
      expectChipsClear(layout);
      for (const e of layout.edges) {
        for (const p of samplePath(e.segments, 8)) {
          expect(p.x).toBeGreaterThanOrEqual(layout.bounds.minX - 0.5);
          expect(p.x).toBeLessThanOrEqual(layout.bounds.maxX + 0.5);
          expect(p.y).toBeGreaterThanOrEqual(layout.bounds.minY - 0.5);
          expect(p.y).toBeLessThanOrEqual(layout.bounds.maxY + 0.5);
        }
      }
    }
  });
});
