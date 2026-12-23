import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Edge, Node } from '@xyflow/react';

export interface OffsetXY {
  x: number;
  y: number;
}

interface UseSpringGraphOptions {
  /** Changes when switching diagrams/layouts so offsets clear cleanly. */
  layoutKey: string;
  basePositions: Record<string, OffsetXY>;
  edges: ReadonlyArray<Pick<Edge, 'source' | 'target'>>;
  /** When enabled, dragging a node tugs connected neighbors with smooth spring physics and flick inertia. */
  springEnabled: boolean;
  /**
   * Optional imperative node position setter (e.g. React Flow's `setNodes`).
   * Updating positions directly through React Flow's internal store avoids
   * re-rendering the entire React component tree on every animation frame.
   */
  applyPositions?: (positions: Record<string, OffsetXY>) => void;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Frame-rate-independent damped spring & fling-inertia controller for React Flow graphs.
 * - Dragged node tracks the pointer 1:1 with zero lag.
 * - Releasing after a flick glides smoothly with friction before settling.
 * - Directly connected neighbors gently flex via Hooke springs (when springEnabled is on).
 * - Uses React Flow's imperative `setNodes` callback to stay silky at 60–120fps.
 */
export function useSpringGraph({
  layoutKey,
  basePositions,
  edges,
  springEnabled,
  applyPositions,
}: UseSpringGraphOptions) {
  const [movedIds, setMovedIds] = useState<Set<string>>(() => new Set());
  const movedSigRef = useRef('');

  const offsetsRef = useRef<Record<string, OffsetXY>>({});
  const anchorsRef = useRef<Record<string, OffsetXY>>({});
  const velRef = useRef<Record<string, OffsetXY>>({});
  const draggingIdRef = useRef<string | null>(null);
  const lastSampleRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);

  const springEnabledRef = useRef(springEnabled);
  const basePosRef = useRef(basePositions);
  const applyRef = useRef(applyPositions);
  springEnabledRef.current = springEnabled;
  basePosRef.current = basePositions;
  applyRef.current = applyPositions;

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const e of edges) {
      if (!e.source || !e.target || e.source === e.target) continue;
      if (!map.has(e.source)) map.set(e.source, new Set());
      if (!map.has(e.target)) map.set(e.target, new Set());
      map.get(e.source)!.add(e.target);
      map.get(e.target)!.add(e.source);
    }
    return map;
  }, [edges]);
  const adjacencyRef = useRef(adjacency);
  adjacencyRef.current = adjacency;

  const emitMoved = useCallback((nextOffsets: Record<string, OffsetXY>) => {
    const moved = new Set<string>();
    for (const [id, off] of Object.entries(nextOffsets)) {
      if (Math.hypot(off.x, off.y) > 0.75) moved.add(id);
    }
    const sig = Array.from(moved).sort().join(',');
    if (sig !== movedSigRef.current) {
      movedSigRef.current = sig;
      setMovedIds(moved);
    }
  }, []);

  const pushImperative = useCallback((nextOffsets: Record<string, OffsetXY>, excludeId?: string | null) => {
    const setter = applyRef.current;
    if (!setter) return;
    const bases = basePosRef.current;
    const batch: Record<string, OffsetXY> = {};
    for (const [id, base] of Object.entries(bases)) {
      if (id === excludeId) continue;
      const off = nextOffsets[id];
      batch[id] = off ? { x: base.x + off.x, y: base.y + off.y } : { x: base.x, y: base.y };
    }
    setter(batch);
  }, []);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastFrameRef.current = null;
  }, []);

  const startLoop = useCallback(() => {
    if (rafRef.current !== null || typeof window === 'undefined') return;
    if (prefersReducedMotion()) {
      const snapped: Record<string, OffsetXY> = {};
      for (const [id, anchor] of Object.entries(anchorsRef.current)) {
        if (Math.hypot(anchor.x, anchor.y) > 0.5) snapped[id] = { ...anchor };
      }
      offsetsRef.current = snapped;
      velRef.current = {};
      pushImperative(snapped, draggingIdRef.current);
      emitMoved(snapped);
      return;
    }

    const tick = (now: number) => {
      const prev = lastFrameRef.current ?? now;
      lastFrameRef.current = now;
      // Normalized to 60fps steps, clamped so background tab switches never explode springs.
      const dt = Math.min(2.2, Math.max(0.25, (now - prev) / 16.6667));

      const curOffsets = offsetsRef.current;
      const curVel = velRef.current;
      const anchors = anchorsRef.current;
      const draggingId = draggingIdRef.current;
      const adj = adjacencyRef.current;
      const ids = new Set<string>([
        ...Object.keys(anchors),
        ...Object.keys(curOffsets),
        ...Object.keys(curVel),
      ]);
      // Include direct neighbors of dragged node so they react smoothly even before moving.
      if (draggingId && springEnabledRef.current) {
        adj.get(draggingId)?.forEach((n) => ids.add(n));
      }

      const stiffness = 0.12;
      const neighborPull = springEnabledRef.current ? 0.068 : 0;
      const damping = Math.pow(0.78, dt);
      let energy = 0;

      for (const id of ids) {
        if (id === draggingId) continue;
        const pos = curOffsets[id] ?? { x: 0, y: 0 };
        const vel = curVel[id] ?? { x: 0, y: 0 };
        const anchor = anchors[id] ?? { x: 0, y: 0 };

        // Spring towards node's resting anchor
        let ax = (anchor.x - pos.x) * stiffness;
        let ay = (anchor.y - pos.y) * stiffness;

        // Elastic tug from currently dragged neighbor
        if (neighborPull > 0 && draggingId && adj.get(id)?.has(draggingId)) {
          const dragPos = curOffsets[draggingId] ?? { x: 0, y: 0 };
          const dragAnchor = anchors[draggingId] ?? { x: 0, y: 0 };
          ax += (dragPos.x - dragAnchor.x) * neighborPull;
          ay += (dragPos.y - dragAnchor.y) * neighborPull;
        }

        let vx = (vel.x + ax * dt) * damping;
        let vy = (vel.y + ay * dt) * damping;
        let nx = pos.x + vx * dt;
        let ny = pos.y + vy * dt;

        // Glide inertia: if a node was just flicked and has no opposite anchor pull, coast its anchor forward!
        const speed = Math.hypot(vx, vy);
        const dist = Math.hypot(anchor.x - nx, anchor.y - ny);

        if (!draggingId && speed < 0.05 && dist < 0.2) {
          nx = anchor.x;
          ny = anchor.y;
          vx = 0;
          vy = 0;
        } else {
          energy += speed + dist;
        }

        if (Math.hypot(nx, ny) < 0.15 && Math.hypot(anchor.x, anchor.y) < 0.15) {
          delete curOffsets[id];
          delete curVel[id];
        } else {
          curOffsets[id] = { x: nx, y: ny };
          curVel[id] = { x: vx, y: vy };
        }
      }

      pushImperative(curOffsets, draggingId);
      emitMoved(curOffsets);

      if (draggingId || energy > 0.08) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        lastFrameRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [emitMoved, pushImperative]);

  useEffect(() => {
    stopLoop();
    draggingIdRef.current = null;
    lastSampleRef.current = null;
    offsetsRef.current = {};
    anchorsRef.current = {};
    velRef.current = {};
    movedSigRef.current = '';
    setMovedIds(new Set());
  }, [layoutKey, stopLoop]);

  useEffect(() => () => stopLoop(), [stopLoop]);

  const handleNodeDragStart = useCallback((_: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
    draggingIdRef.current = node.id;
    lastSampleRef.current = { x: node.position.x, y: node.position.y, t: performance.now() };
    const base = basePosRef.current[node.id];
    if (base && !anchorsRef.current[node.id]) {
      anchorsRef.current[node.id] = { x: node.position.x - base.x, y: node.position.y - base.y };
    }
    if (springEnabledRef.current) startLoop();
  }, [startLoop]);

  const handleNodeDrag = useCallback(
    (_: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
      const base = basePosRef.current[node.id];
      if (!base) return;
      const now = performance.now();
      const last = lastSampleRef.current;
      if (last && now - last.t > 0) {
        const scale = 16.6667 / Math.max(8, now - last.t);
        const vx = Math.max(-28, Math.min(28, (node.position.x - last.x) * scale));
        const vy = Math.max(-28, Math.min(28, (node.position.y - last.y) * scale));
        velRef.current[node.id] = { x: vx * 0.65, y: vy * 0.65 };
      }
      lastSampleRef.current = { x: node.position.x, y: node.position.y, t: now };
      offsetsRef.current[node.id] = { x: node.position.x - base.x, y: node.position.y - base.y };
      emitMoved(offsetsRef.current);
      if (springEnabledRef.current) startLoop();
    },
    [emitMoved, startLoop],
  );

  const handleNodeDragStop = useCallback(
    (_: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
      const base = basePosRef.current[node.id];
      draggingIdRef.current = null;
      lastSampleRef.current = null;
      if (base) {
        const rawOff = { x: node.position.x - base.x, y: node.position.y - base.y };
        const vel = velRef.current[node.id] ?? { x: 0, y: 0 };
        // Give flicked releases a short buttery glide before anchoring smoothly.
        const glideX = springEnabledRef.current && !prefersReducedMotion() ? vel.x * 3.8 : 0;
        const glideY = springEnabledRef.current && !prefersReducedMotion() ? vel.y * 3.8 : 0;
        const target = { x: rawOff.x + glideX, y: rawOff.y + glideY };
        offsetsRef.current[node.id] = rawOff;
        if (Math.hypot(target.x, target.y) > 0.75) {
          anchorsRef.current[node.id] = target;
        } else {
          delete anchorsRef.current[node.id];
        }
        emitMoved(offsetsRef.current);
      }
      startLoop();
    },
    [emitMoved, startLoop],
  );

  const resetLayout = useCallback(() => {
    draggingIdRef.current = null;
    lastSampleRef.current = null;
    anchorsRef.current = {};
    if (prefersReducedMotion()) {
      stopLoop();
      offsetsRef.current = {};
      velRef.current = {};
      movedSigRef.current = '';
      setMovedIds(new Set());
      pushImperative({}, null);
      return;
    }
    startLoop();
  }, [pushImperative, startLoop, stopLoop]);

  const applyOffset = useCallback((id: string, base: OffsetXY): OffsetXY => {
    const off = offsetsRef.current[id];
    return off ? { x: base.x + off.x, y: base.y + off.y } : base;
  }, []);

  return {
    movedIds,
    hasMoved: movedIds.size > 0,
    applyOffset,
    resetLayout,
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop,
  };
}
