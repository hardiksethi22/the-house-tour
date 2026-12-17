// Deterministic layout for the Tailmesh graph.
//
// Every card has the same size and sits on an even grid: zones are top-aligned
// columns (stacked bands on phones) and each subnet hangs under the router that
// advertises it. Edges are routed only through the gaps between cards: adjacent
// columns get a single curve, longer jumps travel along a channel between rows,
// and same-column links loop out to a side gutter. Port chips are placed only
// where they do not cover a card, a header or another chip.
//
// Pure and framework-free so the geometry can be unit tested.

import type {
  TailmeshEdge,
  TailmeshPeer,
  TailmeshSubnetZone,
  TailmeshZone,
} from '../../../../shared/types';
import { compactEdgeLabel, edgeLabelHalfWidth, emptyBounds, includeRect, type GraphBounds } from './graphLayout';

export const CARD_W = 224;
export const CARD_H = 112;
export const HEADER_H = 24;
export const COL_GAP = 224;
export const ROW_GAP = 88;
export const V_ROW_GAP = 48;
export const V_BAND_GAP = 48;
const HEADER_GAP = 16;
const LABEL_HALF_H = 12;
const LANE = 14;
const GUTTER_BASE = 20;
const SIDE_PORT_STEP = 18;
const SIDE_PORT_INSET = 22;
const END_PORT_STEP = 24;
const CARD_MARGIN = 6;
const LABEL_MARGIN = 4;
const LABEL_NUDGE = 14;

const ZONE_ORDER: TailmeshZone[] = ['admin', 'cloud-edge', 'homeserver'];

export interface Point {
  x: number;
  y: number;
}

export type PathSegment =
  | { kind: 'line'; from: Point; to: Point }
  | { kind: 'cubic'; from: Point; c1: Point; c2: Point; to: Point };

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface MeshCard {
  id: string;
  kind: 'peer' | 'subnet';
  x: number;
  y: number;
  /** Zone column (horizontal) or band (vertical). */
  col: number;
  row: number;
  /** Position in reading order, top to bottom. */
  seq: number;
  peer?: TailmeshPeer;
  subnet?: TailmeshSubnetZone;
}

export interface MeshHeader {
  id: string;
  zone: TailmeshZone;
  x: number;
  y: number;
  online: number;
  total: number;
}

export interface MeshEdgeLabel {
  x: number;
  y: number;
  halfW: number;
  text: string;
}

export type MeshRoute = 'adjacent' | 'stack' | 'loop' | 'channel';

export interface MeshEdgeLayout {
  id: string;
  edge: TailmeshEdge;
  route: MeshRoute;
  segments: PathSegment[];
  path: string;
  label?: MeshEdgeLabel;
  /** True when a device or edge is selected and this edge is not part of it. */
  dimmed: boolean;
}

export interface MeshLayout {
  cards: MeshCard[];
  headers: MeshHeader[];
  edges: MeshEdgeLayout[];
  /** Cards outside the current focus, drawn faded. */
  dimmedCardIds: Set<string>;
  /** Drawing extent without focus-only chips, so selecting never resizes the canvas. */
  bounds: GraphBounds;
}

export interface MeshLayoutInput {
  peers: TailmeshPeer[];
  subnetZones: TailmeshSubnetZone[];
  edges: TailmeshEdge[];
  originId?: string;
  vertical: boolean;
  showSubnetZones: boolean;
  showAclPorts: boolean;
  showBlocked: boolean;
  focusPeerId?: string | null;
  focusEdgeId?: string | null;
}

type Side = 'left' | 'right' | 'top' | 'bottom';

interface Work {
  idx: number;
  edge: TailmeshEdge;
  s: MeshCard;
  t: MeshCard;
  route: MeshRoute;
  sSide: Side;
  tSide: Side;
  lane: number;
  loopSide: 'left' | 'right';
  channelY: number;
  sPort: Point;
  tPort: Point;
  segments: PathSegment[];
  labelSpots: Point[];
  /** Loops only: the gutter's outward direction, so a chip can sit beside its line. */
  labelShift: number;
  /** Channels only: the straight run, along which a blocked chip may slide sideways. */
  labelRun: [number, number] | null;
}

/** `*:*` style edges: everything is allowed, so a chip adds no information. */
export function isWildcardEdge(edge: TailmeshEdge): boolean {
  return Boolean(edge.fullAccess) || edge.label.trim() === '*:*';
}

/** Short chip text; the full label stays in the chip's title and accessible name. */
export function edgeChipText(edge: TailmeshEdge): string {
  if (edge.kind === 'isolation-blocked') {
    const bare = edge.label.replace(/^Blocked:\s*/i, '').replace(/\s*\(([^)]*)\)/, ' $1').trim();
    return compactEdgeLabel(bare || edge.label);
  }
  return compactEdgeLabel(edge.label);
}

function center(card: MeshCard): Point {
  return { x: card.x + CARD_W / 2, y: card.y + CARD_H / 2 };
}

function cardRect(card: MeshCard, margin = 0): Rect {
  return { x0: card.x - margin, y0: card.y - margin, x1: card.x + CARD_W + margin, y1: card.y + CARD_H + margin };
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

function intervalsFree(list: Array<[number, number]>, lo: number, hi: number, gap: number): boolean {
  return list.every(([a, b]) => hi + gap <= a || lo - gap >= b);
}

function quadToCubic(from: Point, ctrl: Point, to: Point): PathSegment {
  return {
    kind: 'cubic',
    from,
    c1: { x: from.x + (2 / 3) * (ctrl.x - from.x), y: from.y + (2 / 3) * (ctrl.y - from.y) },
    c2: { x: to.x + (2 / 3) * (ctrl.x - to.x), y: to.y + (2 / 3) * (ctrl.y - to.y) },
    to,
  };
}

export function pointOnSegment(seg: PathSegment, t: number): Point {
  if (seg.kind === 'line') {
    return { x: seg.from.x + (seg.to.x - seg.from.x) * t, y: seg.from.y + (seg.to.y - seg.from.y) * t };
  }
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * seg.from.x + b * seg.c1.x + c * seg.c2.x + d * seg.to.x,
    y: a * seg.from.y + b * seg.c1.y + c * seg.c2.y + d * seg.to.y,
  };
}

/** Evenly spaced points along every segment (endpoints included). */
export function samplePath(segments: PathSegment[], perSegment = 24): Point[] {
  const pts: Point[] = [];
  for (const seg of segments) {
    for (let i = 0; i <= perSegment; i += 1) pts.push(pointOnSegment(seg, i / perSegment));
  }
  return pts;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

export function segmentsToPath(segments: PathSegment[]): string {
  if (segments.length === 0) return '';
  let d = `M ${round(segments[0].from.x)} ${round(segments[0].from.y)}`;
  for (const seg of segments) {
    d +=
      seg.kind === 'line'
        ? ` L ${round(seg.to.x)} ${round(seg.to.y)}`
        : ` C ${round(seg.c1.x)} ${round(seg.c1.y)}, ${round(seg.c2.x)} ${round(seg.c2.y)}, ${round(seg.to.x)} ${round(seg.to.y)}`;
  }
  return d;
}

function sortPeers(list: TailmeshPeer[], originId?: string): void {
  list.sort((a, b) => {
    if ((a.id === originId) !== (b.id === originId)) return a.id === originId ? -1 : 1;
    if (a.online !== b.online) return a.online ? -1 : 1;
    return a.hostName.localeCompare(b.hostName);
  });
}

export function layoutMesh(input: MeshLayoutInput): MeshLayout {
  const { vertical } = input;
  const visiblePeerIds = new Set(input.peers.map((p) => p.id));
  const byZone = new Map<TailmeshZone, TailmeshPeer[]>(ZONE_ORDER.map((z) => [z, []]));
  for (const p of input.peers) byZone.get(p.zone)?.push(p);
  const subnetZones = input.showSubnetZones
    ? input.subnetZones.filter((z) => visiblePeerIds.has(z.routerPeerId))
    : [];

  // 1. Cards on the grid.
  const cards: MeshCard[] = [];
  const headers: MeshHeader[] = [];
  const cardById = new Map<string, MeshCard>();
  let seq = 0;
  let col = 0;
  let cursorY = 0;
  for (const zone of ZONE_ORDER) {
    const list = byZone.get(zone) ?? [];
    if (list.length === 0) continue;
    sortPeers(list, input.originId);
    const routerRow = new Map(list.map((p, i) => [p.id, i]));
    const subnets = subnetZones
      .filter((z) => routerRow.has(z.routerPeerId))
      .sort(
        (a, b) =>
          (routerRow.get(a.routerPeerId) ?? 0) - (routerRow.get(b.routerPeerId) ?? 0) ||
          a.cidr.localeCompare(b.cidr),
      );
    const members: Array<{ peer?: TailmeshPeer; subnet?: TailmeshSubnetZone }> = [
      ...list.map((peer) => ({ peer })),
      ...subnets.map((subnet) => ({ subnet })),
    ];
    const x = vertical ? 0 : col * (CARD_W + COL_GAP);
    const headerY = vertical ? cursorY : -(HEADER_GAP + HEADER_H);
    headers.push({
      id: `header-${zone}`,
      zone,
      x,
      y: headerY,
      online: list.filter((p) => p.online).length,
      total: list.length,
    });
    const top = vertical ? cursorY + HEADER_H + HEADER_GAP : 0;
    const rowStep = CARD_H + (vertical ? V_ROW_GAP : ROW_GAP);
    members.forEach((m, row) => {
      const card: MeshCard = {
        id: m.peer ? m.peer.id : m.subnet!.id,
        kind: m.peer ? 'peer' : 'subnet',
        x,
        y: top + row * rowStep,
        col,
        row,
        seq: seq++,
        peer: m.peer,
        subnet: m.subnet,
      };
      cards.push(card);
      cardById.set(card.id, card);
    });
    if (vertical) cursorY = top + members.length * rowStep - V_ROW_GAP + V_BAND_GAP;
    col += 1;
  }
  const lastCol = col - 1;

  const visibleEdges = input.edges.filter((e) => {
    if (e.kind === 'isolation-blocked' && !input.showBlocked) return false;
    if (e.kind === 'subnet' && !input.showSubnetZones) return false;
    return e.sourcePeerId !== e.targetPeerId && cardById.has(e.sourcePeerId) && cardById.has(e.targetPeerId);
  });

  // 2. Route class per edge.
  const work: Work[] = visibleEdges.map((edge, idx) => {
    const s = cardById.get(edge.sourcePeerId)!;
    const t = cardById.get(edge.targetPeerId)!;
    const dr = t.row - s.row;
    const dc = t.col - s.col;
    let route: MeshRoute;
    let sSide: Side;
    let tSide: Side;
    if (dc === 0 && Math.abs(dr) === 1) {
      route = 'stack';
      sSide = dr > 0 ? 'bottom' : 'top';
      tSide = dr > 0 ? 'top' : 'bottom';
    } else if (vertical || dc === 0) {
      route = 'loop';
      sSide = 'left';
      tSide = 'left';
    } else {
      route = Math.abs(dc) === 1 ? 'adjacent' : 'channel';
      sSide = dc > 0 ? 'right' : 'left';
      tSide = dc > 0 ? 'left' : 'right';
    }
    return {
      idx,
      edge,
      s,
      t,
      route,
      sSide,
      tSide,
      lane: 0,
      loopSide: 'left',
      channelY: 0,
      sPort: { x: 0, y: 0 },
      tPort: { x: 0, y: 0 },
      segments: [],
      labelSpots: [],
      labelShift: 0,
      labelRun: null,
    };
  });

  // 3. Loops: a side gutter and the innermost free lane (short loops nest inside long ones).
  const loopLanes = new Map<string, Array<Array<[number, number]>>>();
  const loops = work
    .filter((w) => w.route === 'loop')
    .sort((a, b) => Math.abs(a.t.y - a.s.y) - Math.abs(b.t.y - b.s.y) || a.idx - b.idx);
  for (const w of loops) {
    const lo = Math.min(w.s.y, w.t.y);
    const hi = Math.max(w.s.y, w.t.y) + CARD_H;
    const down = w.t.y > w.s.y;
    const sides: Array<'left' | 'right'> = vertical
      ? down
        ? ['right', 'left']
        : ['left', 'right']
      : [w.s.col === lastCol && lastCol > 0 ? 'right' : 'left'];
    let best: { side: 'left' | 'right'; lane: number } | null = null;
    for (const side of sides) {
      const lanes = loopLanes.get(`${vertical ? 0 : w.s.col}:${side}`) ?? [];
      let lane = lanes.findIndex((list) => intervalsFree(list, lo, hi, 0));
      if (lane === -1) lane = lanes.length;
      if (!best || lane < best.lane) best = { side, lane };
    }
    const key = `${vertical ? 0 : w.s.col}:${best!.side}`;
    const lanes = loopLanes.get(key) ?? [];
    while (lanes.length <= best!.lane) lanes.push([]);
    lanes[best!.lane].push([lo, hi]);
    loopLanes.set(key, lanes);
    w.loopSide = best!.side;
    w.lane = best!.lane;
    w.sSide = best!.side;
    w.tSide = best!.side;
  }

  // 4. Channels: the row gap (or the lane above/below the grid) closest to both ends.
  const rowStep = CARD_H + ROW_GAP;
  const maxRows = cards.reduce((m, c) => Math.max(m, c.row + 1), 0);
  const gridBottom = cards.reduce((m, c) => Math.max(m, c.y + CARD_H), 0);
  const topBase = -(HEADER_GAP + HEADER_H) - 20;
  const gapOffsets = [0, -LANE, LANE, -2 * LANE, 2 * LANE];
  const channelLanes = new Map<string, Array<Array<[number, number]>>>();
  const channels = work
    .filter((w) => w.route === 'channel')
    .sort((a, b) => Math.abs(a.t.col - a.s.col) - Math.abs(b.t.col - b.s.col) || a.idx - b.idx);
  for (const w of channels) {
    const sy = center(w.s).y;
    const ty = center(w.t).y;
    const x0 = Math.min(w.s.x, w.t.x);
    const x1 = Math.max(w.s.x, w.t.x) + CARD_W;
    const options: Array<{ key: string; y: (lane: number) => number; max: number; penalty: number }> = [
      { key: 'top', y: (k) => topBase - k * LANE, max: 8, penalty: 24 },
      { key: 'bottom', y: (k) => gridBottom + 28 + k * LANE, max: 8, penalty: 24 },
    ];
    for (let r = 0; r < maxRows - 1; r += 1) {
      const mid = r * rowStep + CARD_H + ROW_GAP / 2;
      options.push({ key: `gap${r}`, y: (k) => mid + gapOffsets[k], max: gapOffsets.length, penalty: 0 });
    }
    let best: { key: string; lane: number; y: number; cost: number } | null = null;
    for (const opt of options) {
      const lanes = channelLanes.get(opt.key) ?? [];
      let lane = lanes.findIndex((list) => intervalsFree(list, x0, x1, 8));
      if (lane === -1) lane = lanes.length;
      if (lane >= opt.max) continue;
      const y = opt.y(lane);
      const cost = Math.abs(sy - y) + Math.abs(ty - y) + opt.penalty + lane * 2 * LANE;
      if (!best || cost < best.cost) best = { key: opt.key, lane, y, cost };
    }
    const lanes = channelLanes.get(best!.key) ?? [];
    while (lanes.length <= best!.lane) lanes.push([]);
    lanes[best!.lane].push([x0, x1]);
    channelLanes.set(best!.key, lanes);
    w.lane = best!.lane;
    w.channelY = best!.y;
  }

  // 5. Ports: spread every card side's attachments so lines never share a point,
  // ordered by where each line heads to keep fans free of crossings.
  interface PortReq {
    w: Work;
    end: 's' | 't';
    card: MeshCard;
    side: Side;
    key: number;
  }
  const portGroups = new Map<string, PortReq[]>();
  const addPort = (req: PortReq) => {
    const k = `${req.card.id}:${req.side}`;
    const list = portGroups.get(k) ?? [];
    list.push(req);
    portGroups.set(k, list);
  };
  for (const w of work) {
    for (const end of ['s', 't'] as const) {
      const card = end === 's' ? w.s : w.t;
      const other = end === 's' ? w.t : w.s;
      const side = end === 's' ? w.sSide : w.tSide;
      let key: number;
      if (w.route === 'stack') key = 0;
      else if (w.route === 'channel') key = w.channelY;
      else if (w.route === 'adjacent') key = center(other).y;
      else {
        const isUpper = card.y < other.y;
        key = isUpper ? card.y + CARD_H + 1000 - w.lane : card.y - 1000 + w.lane;
      }
      addPort({ w, end, card, side, key });
    }
  }
  for (const list of portGroups.values()) {
    list.sort((a, b) => a.key - b.key || a.w.idx - b.w.idx);
    const n = list.length;
    list.forEach((req, i) => {
      const { card, side } = req;
      let p: Point;
      if (side === 'left' || side === 'right') {
        const step = n > 1 ? Math.min(SIDE_PORT_STEP, (CARD_H - 2 * SIDE_PORT_INSET) / (n - 1)) : 0;
        const y = card.y + CARD_H / 2 + (i - (n - 1) / 2) * step;
        p = { x: side === 'left' ? card.x : card.x + CARD_W, y };
      } else {
        const step = n > 1 ? Math.min(END_PORT_STEP, (CARD_W - 80) / (n - 1)) : 0;
        const x = card.x + CARD_W / 2 + (i - (n - 1) / 2) * step;
        p = { x, y: side === 'top' ? card.y : card.y + CARD_H };
      }
      if (req.end === 's') req.w.sPort = p;
      else req.w.tPort = p;
    });
  }

  // 6. Geometry.
  const colCenters = new Map<number, number>();
  for (const c of cards) colCenters.set(c.col, c.x + CARD_W / 2);
  for (const w of work) {
    const a = w.sPort;
    const b = w.tPort;
    if (w.route === 'stack') {
      const dy = (b.y - a.y) / 2;
      const seg: PathSegment = { kind: 'cubic', from: a, c1: { x: a.x, y: a.y + dy }, c2: { x: b.x, y: b.y - dy }, to: b };
      w.segments = [seg];
      w.labelSpots = [0.5, 0.35, 0.65].map((t) => pointOnSegment(seg, t));
    } else if (w.route === 'adjacent') {
      const half = (b.x - a.x) / 2;
      const seg: PathSegment = { kind: 'cubic', from: a, c1: { x: a.x + half, y: a.y }, c2: { x: b.x - half, y: b.y }, to: b };
      w.segments = [seg];
      const onLine = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78].map((t) => pointOnSegment(seg, t));
      // Parallel lines are closer than a chip is tall, so a chip may also hang just off its line.
      w.labelSpots = [
        ...onLine,
        ...onLine.flatMap((p) => [
          { x: p.x, y: p.y - LABEL_NUDGE },
          { x: p.x, y: p.y + LABEL_NUDGE },
        ]),
      ];
    } else if (w.route === 'channel') {
      const dir = b.x > a.x ? 1 : -1;
      const run = COL_GAP * 0.62;
      const cy = w.channelY;
      const p1 = { x: a.x + dir * run, y: cy };
      const p2 = { x: b.x - dir * run, y: cy };
      const s1: PathSegment = { kind: 'cubic', from: a, c1: { x: a.x + (dir * run) / 2, y: a.y }, c2: { x: a.x + (dir * run) / 2, y: cy }, to: p1 };
      const s2: PathSegment = { kind: 'line', from: p1, to: p2 };
      const s3: PathSegment = { kind: 'cubic', from: p2, c1: { x: b.x - (dir * run) / 2, y: cy }, c2: { x: b.x - (dir * run) / 2, y: b.y }, to: b };
      w.segments = [s1, s2, s3];
      const midX = (p1.x + p2.x) / 2;
      const spots: Point[] = [];
      const lo = Math.min(p1.x, p2.x);
      const hi = Math.max(p1.x, p2.x);
      for (const cx of colCenters.values()) if (cx > lo && cx < hi) spots.push({ x: cx, y: cy });
      for (const cx of colCenters.values()) {
        const gx = cx + (CARD_W + COL_GAP) / 2;
        if (gx > lo && gx < hi) spots.push({ x: gx, y: cy });
      }
      spots.sort((p, q) => Math.abs(p.x - midX) - Math.abs(q.x - midX));
      w.labelSpots = [...spots, pointOnSegment(s1, 0.5), pointOnSegment(s3, 0.5)];
      w.labelRun = [lo, hi];
    } else {
      const sign = w.loopSide === 'right' ? 1 : -1;
      const gx = (w.loopSide === 'right' ? w.s.x + CARD_W : w.s.x) + sign * (GUTTER_BASE + w.lane * LANE);
      const vdir = b.y > a.y ? 1 : -1;
      const r = Math.min(10, Math.abs(b.y - a.y) / 2);
      const c1: Point = { x: gx - sign * r, y: a.y };
      const c2: Point = { x: gx, y: a.y + vdir * r };
      const c3: Point = { x: gx, y: b.y - vdir * r };
      const c4: Point = { x: gx - sign * r, y: b.y };
      w.segments = [
        { kind: 'line', from: a, to: c1 },
        quadToCubic(c1, { x: gx, y: a.y }, c2),
        { kind: 'line', from: c2, to: c3 },
        quadToCubic(c3, { x: gx, y: b.y }, c4),
        { kind: 'line', from: c4, to: b },
      ];
      const spots: Point[] = [];
      for (const t of [0.5, 0.3, 0.7]) {
        const y = c2.y + (c3.y - c2.y) * t;
        spots.push({ x: gx, y });
      }
      w.labelSpots = spots;
      w.labelShift = sign;
    }
  }

  // 7. Focus: the selected device's links (or the selected edge) stay lit.
  const focusEdge = input.focusEdgeId && work.some((w) => w.edge.id === input.focusEdgeId) ? input.focusEdgeId : null;
  const focusPeer = !focusEdge && input.focusPeerId && cardById.has(input.focusPeerId) ? input.focusPeerId : null;
  const hasFocus = Boolean(focusEdge || focusPeer);
  const isLit = (e: TailmeshEdge) =>
    focusEdge ? e.id === focusEdge : focusPeer ? e.sourcePeerId === focusPeer || e.targetPeerId === focusPeer : false;
  const litCards = new Set<string>();
  if (focusPeer) litCards.add(focusPeer);
  for (const w of work) {
    if (isLit(w.edge)) {
      litCards.add(w.s.id);
      litCards.add(w.t.id);
    }
  }

  // 8. Chips.
  const blockers: Rect[] = [
    ...cards.map((c) => cardRect(c, CARD_MARGIN)),
    ...headers.map((h) => ({ x0: h.x, y0: h.y, x1: h.x + CARD_W, y1: h.y + HEADER_H })),
  ];
  // Vertical links between stacked cards cross the row gaps where channel chips sit.
  const stackLines = work
    .filter((w) => w.route === 'stack')
    .map((w) => ({
      idx: w.idx,
      rect: {
        x0: Math.min(w.sPort.x, w.tPort.x) - 3,
        y0: Math.min(w.sPort.y, w.tPort.y),
        x1: Math.max(w.sPort.x, w.tPort.x) + 3,
        y1: Math.max(w.sPort.y, w.tPort.y),
      },
    }));
  const placeLabels = (withFocus: boolean): Map<number, MeshEdgeLabel> => {
    const placed: Rect[] = [];
    const out = new Map<number, MeshEdgeLabel>();
    const wanted: Array<{ w: Work; forced: boolean; rank: number }> = [];
    for (const w of work) {
      const e = w.edge;
      if (!e.label) continue;
      const lit = withFocus && hasFocus && isLit(e);
      if (withFocus && hasFocus && !lit) continue;
      // Phone gutters are too narrow for chips; there only focused links get one.
      if (vertical && !lit && w.route !== 'stack') continue;
      if (e.kind === 'isolation-blocked') wanted.push({ w, forced: lit, rank: lit ? 0 : 1 });
      else if (e.kind === 'subnet') {
        if (lit) wanted.push({ w, forced: true, rank: 0 });
      } else if (input.showAclPorts && (lit || !isWildcardEdge(e))) {
        wanted.push({ w, forced: lit, rank: lit ? 0 : 2 });
      }
    }
    wanted.sort((a, b) => a.rank - b.rank || a.w.idx - b.w.idx);
    for (const { w, forced } of wanted) {
      const text = edgeChipText(w.edge);
      const halfW = edgeLabelHalfWidth(text, Boolean(w.edge.conditional));
      let chosen: { p: Point; rect: Rect } | null = null;
      let fallback: { p: Point; rect: Rect; cost: number } | null = null;
      const run = w.labelRun;
      const spots = w.labelShift
        ? [...w.labelSpots, ...w.labelSpots.map((p) => ({ x: p.x + w.labelShift * (halfW - 4), y: p.y }))]
        : run
          ? w.labelSpots.flatMap((p) => [
              p,
              ...[p.x + halfW + 8, p.x - halfW - 8]
                .filter((x) => p.y === w.channelY && x - halfW >= run[0] && x + halfW <= run[1])
                .map((x) => ({ x, y: p.y })),
            ])
          : w.labelSpots;
      for (const p of spots) {
        const rect = { x0: p.x - halfW, y0: p.y - LABEL_HALF_H, x1: p.x + halfW, y1: p.y + LABEL_HALF_H };
        const hitCards =
          blockers.reduce((sum, b) => sum + overlapArea(rect, b), 0) +
          stackLines.reduce((sum, l) => sum + (l.idx === w.idx ? 0 : overlapArea(rect, l.rect)), 0);
        const hitLabels = placed.reduce(
          (sum, b) =>
            sum +
            overlapArea(rect, { x0: b.x0 - LABEL_MARGIN, y0: b.y0 - LABEL_MARGIN, x1: b.x1 + LABEL_MARGIN, y1: b.y1 + LABEL_MARGIN }),
          0,
        );
        if (hitCards === 0 && hitLabels === 0) {
          chosen = { p, rect };
          break;
        }
        const cost = hitCards + hitLabels;
        if (!fallback || cost < fallback.cost) fallback = { p, rect, cost };
      }
      if (!chosen && forced && fallback) chosen = fallback;
      if (!chosen) continue;
      placed.push(chosen.rect);
      out.set(w.idx, { x: chosen.p.x, y: chosen.p.y, halfW, text });
    }
    return out;
  };
  const baseLabels = placeLabels(false);
  const labels = hasFocus ? placeLabels(true) : baseLabels;

  // 9. Extent, independent of focus so selecting a device never moves the canvas.
  const bounds = emptyBounds();
  for (const c of cards) includeRect(bounds, c.x, c.y, CARD_W, CARD_H);
  for (const h of headers) includeRect(bounds, h.x, h.y, CARD_W, HEADER_H);
  for (const w of work) {
    for (const seg of w.segments) {
      includeRect(bounds, seg.from.x, seg.from.y);
      includeRect(bounds, seg.to.x, seg.to.y);
      if (seg.kind === 'cubic') {
        includeRect(bounds, seg.c1.x, seg.c1.y);
        includeRect(bounds, seg.c2.x, seg.c2.y);
      }
    }
  }
  for (const l of baseLabels.values()) {
    includeRect(bounds, l.x - l.halfW, l.y - LABEL_HALF_H, l.halfW * 2, LABEL_HALF_H * 2);
  }

  const edges: MeshEdgeLayout[] = work.map((w) => ({
    id: w.edge.id,
    edge: w.edge,
    route: w.route,
    segments: w.segments,
    path: segmentsToPath(w.segments),
    label: labels.get(w.idx),
    dimmed: hasFocus && !isLit(w.edge),
  }));

  const dimmedCardIds = new Set<string>();
  if (hasFocus) for (const c of cards) if (!litCards.has(c.id)) dimmedCardIds.add(c.id);

  return { cards, headers, edges, dimmedCardIds, bounds };
}
