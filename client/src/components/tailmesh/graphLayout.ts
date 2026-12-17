// Pure helpers for the Tailmesh graph layout, kept separate so they can be unit tested.

/** Shortens long port lists on edge chips (":443, :3100, :8080" -> ":443, :3100 +1"). */
export function compactEdgeLabel(label: string, maxItems = 2): string {
  const parts = label.split(/,\s*/).filter(Boolean);
  if (parts.length <= maxItems) return label;
  return `${parts.slice(0, maxItems).join(', ')} +${parts.length - maxItems}`;
}

/** Approximate half-width of an edge chip (11px monospace text plus padding and icon). */
export function edgeLabelHalfWidth(label: string, conditional = false): number {
  return (compactEdgeLabel(label).length * 6.7 + 30 + (conditional ? 84 : 0)) / 2;
}

export interface GraphBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function emptyBounds(): GraphBounds {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function includeRect(b: GraphBounds, x: number, y: number, w = 0, h = 0): void {
  b.minX = Math.min(b.minX, x);
  b.minY = Math.min(b.minY, y);
  b.maxX = Math.max(b.maxX, x + w);
  b.maxY = Math.max(b.maxY, y + h);
}

/**
 * Peak offset of a cubic Bézier whose two control points share one coordinate
 * (`control`) while its end points sit at `end`: the curve reaches 3/4 of the way.
 */
export function bezierPeak(end: number, control: number): number {
  return end + (control - end) * 0.75;
}

/**
 * Width/height ratio for the canvas so the graph fills it without dead space.
 * `minWidth` stops a one-column mesh from producing an enormous canvas.
 */
export function canvasAspectRatio(bounds: GraphBounds, minWidth: number, minHeight = 160): number {
  const spanX = bounds.maxX - bounds.minX;
  const spanY = bounds.maxY - bounds.minY;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) return 16 / 9;
  const w = Math.max(minWidth, spanX);
  const h = Math.max(minHeight, spanY);
  return h > 0 ? w / h : 16 / 9;
}
