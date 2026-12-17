/**
 * Deterministic geometry for the policy blueprint diagram.
 *
 * Card heights are derived from their content (the card renders fixed-height rows), so
 * columns stack with an even gap and every node can carry its exact `measured` size.
 * Edge labels are then placed along their curves so they avoid each other and the cards.
 */

export const POLICY_CARD_W = 238;
export const POLICY_ROW_GAP = 28;
export const POLICY_FIRST_ROW_Y = 64;
/** Authority → source carries only short "owns" chips; source → target carries every rule. */
export const POLICY_COL_X = [0, POLICY_CARD_W + 136, POLICY_CARD_W * 2 + 136 + 312] as const;

// Row metrics, mirrored by the fixed-height rows in PolicyBlueprintNode.
const CARD_CHROME = 26; // p-3 top and bottom plus the 1px border
const HEADER_ROW = 32;
const BADGE_ROW = 20;
const BADGE_GAP = 4;
const BADGES_TOP = 8;
const ATTRS_ROW = 6 + 20;
const FOOTER_ROW = 8 + 24;

export const POLICY_MAX_BADGES = 3;

export interface PolicyCardContent {
  badges: number;
  attrs: boolean;
  matched: boolean;
}

export function policyCardHeight({ badges, attrs, matched }: PolicyCardContent): number {
  const shown = Math.min(badges, POLICY_MAX_BADGES);
  let h = CARD_CHROME + HEADER_ROW;
  if (shown > 0) h += BADGES_TOP + shown * BADGE_ROW + (shown - 1) * BADGE_GAP;
  if (attrs) h += ATTRS_ROW;
  if (matched) h += FOOTER_ROW;
  return h;
}

/** Top-aligned y positions for cards of the given heights. */
export function stackColumn(heights: number[], top = POLICY_FIRST_ROW_Y, gap = POLICY_ROW_GAP): number[] {
  const ys: number[] = [];
  let y = top;
  for (const h of heights) {
    ys.push(y);
    y += h + gap;
  }
  return ys;
}

/**
 * Stable barycentre ordering: items with neighbours sort by the mean index of those
 * neighbours (fewer crossings); items without keep their relative place at the end.
 */
export function orderByBarycenter<T>(items: T[], neighbourIndices: (item: T) => number[]): T[] {
  return items
    .map((item, i) => {
      const n = neighbourIndices(item);
      const bary = n.length > 0 ? n.reduce((a, b) => a + b, 0) / n.length : Number.POSITIVE_INFINITY;
      return { item, i, bary };
    })
    .sort((a, b) => a.bary - b.bary || a.i - b.i)
    .map((e) => e.item);
}

export interface Point {
  x: number;
  y: number;
}

export interface CubicCurve {
  from: Point;
  c1: Point;
  c2: Point;
  to: Point;
}

/** The curve PolicyFlowEdge draws between two handles; `offset` fans parallel rules apart. */
export function policyEdgeCurve(sx: number, sy: number, tx: number, ty: number, offset = 0): CubicCurve {
  const dx = Math.max(55, (tx - sx) * 0.42);
  return {
    from: { x: sx, y: sy },
    c1: { x: sx + dx, y: sy + offset },
    c2: { x: tx - dx, y: ty + offset },
    to: { x: tx, y: ty },
  };
}

export function pointOnCurve({ from, c1, c2, to }: CubicCurve, t: number): Point {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * from.x + b * c1.x + c * c2.x + d * to.x,
    y: a * from.y + b * c1.y + c * c2.y + d * to.y,
  };
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Chip size for an edge label rendered as 10px monospace with px-2 and a 1px border. */
export function policyLabelSize(text: string): { w: number; h: number } {
  return { w: Math.ceil(text.length * 6.1) + 20, h: 22 };
}

export interface LabelRequest {
  id: string;
  curve: CubicCurve;
  text: string;
}

const LABEL_T_CANDIDATES = [0.5, 0.42, 0.58, 0.34, 0.66, 0.27, 0.73, 0.2, 0.8, 0.46, 0.54, 0.38, 0.62, 0.3, 0.7];
const LABEL_PAD = 4;

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Greedy label placement: each label takes the position along its own curve (closest to
 * the middle first) that overlaps neither the cards nor any label already placed. When a
 * crowded gap leaves no free spot, the least-overlapping one wins.
 */
export function placeEdgeLabels(requests: LabelRequest[], obstacles: Rect[]): Map<string, number> {
  const placed: Rect[] = [];
  const result = new Map<string, number>();
  const padded = obstacles.map((o) => ({ x: o.x - LABEL_PAD, y: o.y - LABEL_PAD, w: o.w + 2 * LABEL_PAD, h: o.h + 2 * LABEL_PAD }));
  for (const req of requests) {
    const { w, h } = policyLabelSize(req.text);
    let best: { t: number; cost: number; rect: Rect } | null = null;
    for (const t of LABEL_T_CANDIDATES) {
      const p = pointOnCurve(req.curve, t);
      const rect = { x: p.x - w / 2, y: p.y - h / 2, w, h };
      let cost = 0;
      for (const o of padded) cost += overlapArea(rect, o) * 2;
      for (const o of placed) cost += overlapArea(rect, { x: o.x - LABEL_PAD, y: o.y - LABEL_PAD, w: o.w + 2 * LABEL_PAD, h: o.h + 2 * LABEL_PAD });
      if (!best || cost < best.cost) best = { t, cost, rect };
      if (cost === 0) break;
    }
    placed.push(best!.rect);
    result.set(req.id, best!.t);
  }
  return result;
}
