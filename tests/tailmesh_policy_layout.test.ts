import { describe, expect, it } from 'vitest';
import {
  POLICY_CARD_W,
  POLICY_COL_X,
  POLICY_MAX_BADGES,
  POLICY_ROW_GAP,
  orderByBarycenter,
  placeEdgeLabels,
  pointOnCurve,
  policyCardHeight,
  policyEdgeCurve,
  policyLabelSize,
  stackColumn,
  type LabelRequest,
  type Rect,
} from '../client/src/components/tailmesh/policyLayout.js';

function overlaps(a: Rect, b: Rect): boolean {
  return Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) && Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);
}

function labelRect(req: LabelRequest, t: number): Rect {
  const p = pointOnCurve(req.curve, t);
  const { w, h } = policyLabelSize(req.text);
  return { x: p.x - w / 2, y: p.y - h / 2, w, h };
}

describe('Tailmesh policy diagram layout', () => {
  it('sizes cards from their rows, matching the rendered heights', () => {
    // Values measured from the rendered PolicyBlueprintNode in the demo tailnet.
    expect(policyCardHeight({ badges: 0, attrs: false, matched: false })).toBe(58);
    expect(policyCardHeight({ badges: 2, attrs: false, matched: true })).toBe(142);
    expect(policyCardHeight({ badges: 1, attrs: false, matched: true })).toBe(118);
    // Only the first few badges render, so more must not grow the card.
    expect(policyCardHeight({ badges: 9, attrs: true, matched: true })).toBe(
      policyCardHeight({ badges: POLICY_MAX_BADGES, attrs: true, matched: true }),
    );
  });

  it('stacks a column with one even gap and no overlap', () => {
    const heights = [142, 58, 118, 86];
    const ys = stackColumn(heights, 64);
    expect(ys[0]).toBe(64);
    for (let i = 1; i < ys.length; i++) {
      expect(ys[i] - (ys[i - 1] + heights[i - 1])).toBe(POLICY_ROW_GAP);
    }
  });

  it('keeps the rule gap wider than the ownership gap and columns apart', () => {
    const ownGap = POLICY_COL_X[1] - POLICY_COL_X[0] - POLICY_CARD_W;
    const ruleGap = POLICY_COL_X[2] - POLICY_COL_X[1] - POLICY_CARD_W;
    expect(ownGap).toBeGreaterThan(100);
    expect(ruleGap).toBeGreaterThan(ownGap);
  });

  it('orders a column by the mean row of its neighbours, keeping ties and orphans stable', () => {
    const links: Record<string, number[]> = { a: [3], b: [0], c: [], d: [0, 2], e: [1] };
    expect(orderByBarycenter(['a', 'b', 'c', 'd', 'e'], (k) => links[k])).toEqual(['b', 'd', 'e', 'a', 'c']);
  });

  it('draws the edge curve through its endpoints', () => {
    const c = policyEdgeCurve(10, 20, 400, 300, 12);
    expect(pointOnCurve(c, 0)).toEqual({ x: 10, y: 20 });
    expect(pointOnCurve(c, 1)).toEqual({ x: 400, y: 300 });
  });

  it('spreads a crowded fan of rule labels so none overlap each other or the cards', () => {
    const src: Rect = { x: 0, y: 200, w: POLICY_CARD_W, h: 140 };
    const targets: Rect[] = [0, 1, 2, 3, 4].map((i) => ({ x: 560, y: i * 150, w: POLICY_CARD_W, h: 120 }));
    const texts = ['ACL :443, :8080 +2', 'Grant :443, :8080 +2 +L7', 'SSH check (12h)', 'Block :22 (PASS)', 'SSH accept', 'ACL *:*'];
    const requests: LabelRequest[] = texts.map((text, i) => {
      const t = targets[i % targets.length];
      return {
        id: `e${i}`,
        text,
        curve: policyEdgeCurve(src.x + src.w + 4, src.y + src.h / 2, t.x - 4, t.y + t.h / 2, i === 5 ? 31 : 0),
      };
    });
    const obstacles = [src, ...targets];
    const placed = placeEdgeLabels(requests, obstacles);
    const rects = requests.map((r) => labelRect(r, placed.get(r.id)!));
    for (let i = 0; i < rects.length; i++) {
      for (const card of obstacles) expect(overlaps(rects[i], card), `${requests[i].text} covers a card`).toBe(false);
      for (let j = i + 1; j < rects.length; j++) {
        expect(overlaps(rects[i], rects[j]), `${requests[i].text} overlaps ${requests[j].text}`).toBe(false);
      }
    }
  });

  it('prefers the middle of a free curve', () => {
    const req: LabelRequest = { id: 'x', text: 'owns', curve: policyEdgeCurve(0, 0, 300, 0) };
    expect(placeEdgeLabels([req], []).get('x')).toBe(0.5);
  });
});
