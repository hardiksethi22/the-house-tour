import { describe, expect, it } from 'vitest';
import {
  bezierPeak,
  canvasAspectRatio,
  compactEdgeLabel,
  edgeLabelHalfWidth,
  emptyBounds,
  includeRect,
} from '../client/src/components/tailmesh/graphLayout.js';

describe('Tailmesh graph layout helpers', () => {
  it('compactEdgeLabel keeps short port lists and summarizes long ones', () => {
    expect(compactEdgeLabel(':443')).toBe(':443');
    expect(compactEdgeLabel(':443, :3100')).toBe(':443, :3100');
    expect(compactEdgeLabel(':443, :3100, :8080, :9090')).toBe(':443, :3100 +2');
    expect(compactEdgeLabel(':22, :443, :8080', 1)).toBe(':22 +2');
    expect(compactEdgeLabel('')).toBe('');
  });

  it('edgeLabelHalfWidth grows with the compacted label and the conditional badge', () => {
    const short = edgeLabelHalfWidth(':443');
    const long = edgeLabelHalfWidth(':443, :3100');
    expect(long).toBeGreaterThan(short);
    expect(edgeLabelHalfWidth(':443, :3100, :8080, :9090')).toBe(edgeLabelHalfWidth(':443, :3100 +2'));
    expect(edgeLabelHalfWidth(':443', true) - short).toBeCloseTo(42);
  });

  it('includeRect expands bounds to cover every rectangle and point', () => {
    const b = emptyBounds();
    includeRect(b, 10, 20, 100, 50);
    includeRect(b, -30, 40);
    includeRect(b, 200, -15, 24, 24);
    expect(b).toEqual({ minX: -30, minY: -15, maxX: 224, maxY: 70 });
  });

  it('bezierPeak returns the 3/4 point between end and shared control coordinate', () => {
    expect(bezierPeak(0, -100)).toBe(-75);
    expect(bezierPeak(200, 400)).toBe(350);
  });

  it('canvasAspectRatio matches drawing bounds with sane minimums and fallbacks', () => {
    const b = emptyBounds();
    includeRect(b, 0, 0, 1200, 400);
    expect(canvasAspectRatio(b, 600)).toBe(3);
    // A narrow drawing is widened to minWidth so the canvas never becomes a sliver.
    const narrow = emptyBounds();
    includeRect(narrow, 0, 0, 224, 400);
    expect(canvasAspectRatio(narrow, 800)).toBe(2);
    // A flat drawing uses the minimum height.
    const flat = emptyBounds();
    includeRect(flat, 0, 0, 960, 20);
    expect(canvasAspectRatio(flat, 600)).toBe(6);
    // Empty bounds fall back to 16:9.
    expect(canvasAspectRatio(emptyBounds(), 600)).toBeCloseTo(16 / 9);
  });
});
