import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Edge, Node } from '@xyflow/react';

export interface OffsetXY {
  x: number;
  y: number;
}

interface UseSpringGraphOptions {
  /** Changes when switching diagrams/layouts so offsets load/clear cleanly. */
  layoutKey: string;
  basePositions: Record<string, OffsetXY>;
  edges: ReadonlyArray<Pick<Edge, 'source' | 'target'>>;
  /** When enabled, dragging a node tugs connected neighbors with smooth spring physics and flick inertia. */
  springEnabled: boolean;
  /** Optional localStorage key suffix to remember arranged node layouts across reloads. */
  persistKey?: string;
  /** Approximate card size used for gentle collision separation on drop. */
  nodeSize?: { w: number; h: number };
  /**
   * Imperative node position setter (React Flow's `setNodes`) so springs animate
   * at 60–120fps without re-rendering the entire React component tree.
   */
  applyPositions?: (positions: Record<string, OffsetXY>) => void;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function loadSavedOffsets(storageKey?: string): Record<string, OffsetXY> {
  if (!storageKey || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, OffsetXY> = {};
    for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        val &&
        typeof val === 'object' &&
        typeof (val as OffsetXY).x === 'number' &&
        typeof (val as OffsetXY).y === 'number' &&
        Number.isFinite((val as OffsetXY).x) &&
        Number.isFinite((val as OffsetXY).y)
      ) {
        out[id] = { x: (val as OffsetXY).x, y: (val as OffsetXY).y };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveOffsets(storageKey: string | undefined, anchors: Record<string, OffsetXY>): void {
  if (!storageKey || typeof window === 'undefined') return;
  try {
    const entries = Object.entries(anchors).filter(([, v]) => Math.hypot(v.x, v.y) > 0.75);
    if (entries.length === 0) window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage errors
  }
}

/**
 * Frame-rate-independent damped spring, fling inertia, soft collision separation,
 * single-node double-click reset, drag-vs-click guard, and optional layout persistence.
 */
export function useSpringGraph({
  layoutKey,
  basePositions,
  edges,
  springEnabled,
  persistKey,
  nodeSize,
  applyPositions,
}: UseSpringGraphOptions) {
  const storageKey = persistKey ? `homelab_graph_pos_v1:${persistKey}` : undefined;
  const [movedIds, setMovedIds] = useState<Set<string>>(() => {
    const saved = loadSavedOffsets(storageKey);
    return new Set(Object.keys(saved).filter((id) => Math.hypot(saved[id].x, saved[id].y) > 0.75));
  });
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const movedSigRef = useRef('');

  const initialSaved = useMemo(() => loadSavedOffsets(storageKey), [storageKey]);
  const offsetsRef = useRef<Record<string, OffsetXY>>({ ...initialSaved });
  const anchorsRef = useRef<Record<string, OffsetXY>>({ ...initialSaved });
  const velRef = useRef<Record<string, OffsetXY>>({});
  const draggingIdRef = useRef<string | null>(null);
  const dragStartPosRef = useRef<OffsetXY | null>(null);
  const didDragMoveRef = useRef(false);
  const lastDragEndAtRef = useRef(0);
  const lastSampleRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);

  const springEnabledRef = useRef(springEnabled);
  const basePosRef = useRef(basePositions);
  const applyRef = useRef(applyPositions);
  const nodeSizeRef = useRef(nodeSize);
  const storageKeyRef = useRef(storageKey);
  springEnabledRef.current = springEnabled;
  basePosRef.current = basePositions;
  applyRef.current = applyPositions;
  nodeSizeRef.current = nodeSize;
  storageKeyRef.current = storageKey;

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
      const dt = Math.min(2.2, Math.max(0.25, (now - prev) / 16.6667));

      const curOffsets = offsetsRef.current;
      const curVel = velRef.current;
      const anchors = anchorsRef.current;
      const curDraggingId = draggingIdRef.current;
      const adj = adjacencyRef.current;
      const ids = new Set<string>([
        ...Object.keys(anchors),
        ...Object.keys(curOffsets),
        ...Object.keys(curVel),
      ]);
      if (curDraggingId && springEnabledRef.current) {
        adj.get(curDraggingId)?.forEach((n) => ids.add(n));
      }

      const stiffness = 0.125;
      const neighborPull = springEnabledRef.current ? 0.068 : 0;
      const damping = Math.pow(0.77, dt);
      let energy = 0;

      for (const id of ids) {
        if (id === curDraggingId) continue;
        const pos = curOffsets[id] ?? { x: 0, y: 0 };
        const vel = curVel[id] ?? { x: 0, y: 0 };
        const anchor = anchors[id] ?? { x: 0, y: 0 };

        let ax = (anchor.x - pos.x) * stiffness;
        let ay = (anchor.y - pos.y) * stiffness;

        if (neighborPull > 0 && curDraggingId && adj.get(id)?.has(curDraggingId)) {
          const dragPos = curOffsets[curDraggingId] ?? { x: 0, y: 0 };
          const dragAnchor = anchors[curDraggingId] ?? { x: 0, y: 0 };
          ax += (dragPos.x - dragAnchor.x) * neighborPull;
          ay += (dragPos.y - dragAnchor.y) * neighborPull;
        }

        let vx = (vel.x + ax * dt) * damping;
        let vy = (vel.y + ay * dt) * damping;
        let nx = pos.x + vx * dt;
        let ny = pos.y + vy * dt;

        const speed = Math.hypot(vx, vy);
        const dist = Math.hypot(anchor.x - nx, anchor.y - ny);
        if (!curDraggingId && speed < 0.05 && dist < 0.2) {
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

      pushImperative(curOffsets, curDraggingId);
      emitMoved(curOffsets);

      if (curDraggingId || energy > 0.08) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        lastFrameRef.current = null;
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [emitMoved, pushImperative]);

  // Reload saved offsets whenever layoutKey changes.
  const prevLayoutKeyRef = useRef(layoutKey);
  useEffect(() => {
    if (prevLayoutKeyRef.current === layoutKey) return;
    prevLayoutKeyRef.current = layoutKey;
    stopLoop();
    const saved = loadSavedOffsets(storageKeyRef.current);
    draggingIdRef.current = null;
    setDraggingId(null);
    lastSampleRef.current = null;
    offsetsRef.current = { ...saved };
    anchorsRef.current = { ...saved };
    velRef.current = {};
    movedSigRef.current = '';
    emitMoved(saved);
  }, [layoutKey, stopLoop, emitMoved]);

  useEffect(() => () => stopLoop(), [stopLoop]);

  const separateOverlap = useCallback((id: string, target: OffsetXY): OffsetXY => {
    const size = nodeSizeRef.current;
    const bases = basePosRef.current;
    const myBase = bases[id];
    if (!size || !myBase) return target;
    let outX = target.x;
    let outY = target.y;
    const pad = 18;
    const minW = size.w + pad;
    const minH = size.h + pad;

    for (const [otherId, otherBase] of Object.entries(bases)) {
      if (otherId === id) continue;
      const otherOff = anchorsRef.current[otherId] ?? offsetsRef.current[otherId] ?? { x: 0, y: 0 };
      const dx = myBase.x + outX - (otherBase.x + otherOff.x);
      const dy = myBase.y + outY - (otherBase.y + otherOff.y);
      const overlapX = minW - Math.abs(dx);
      const overlapY = minH - Math.abs(dy);
      if (overlapX > 0 && overlapY > 0) {
        if (overlapX < overlapY) outX += (dx >= 0 ? 1 : -1) * overlapX;
        else outY += (dy >= 0 ? 1 : -1) * overlapY;
      }
    }
    return { x: outX, y: outY };
  }, []);

  const handleNodeDragStart = useCallback(
    (_: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
      draggingIdRef.current = node.id;
      setDraggingId(node.id);
      dragStartPosRef.current = { x: node.position.x, y: node.position.y };
      didDragMoveRef.current = false;
      lastSampleRef.current = { x: node.position.x, y: node.position.y, t: performance.now() };
      const base = basePosRef.current[node.id];
      if (base && !anchorsRef.current[node.id]) {
        anchorsRef.current[node.id] = { x: node.position.x - base.x, y: node.position.y - base.y };
      }
      if (springEnabledRef.current) startLoop();
    },
    [startLoop],
  );

  const handleNodeDrag = useCallback(
    (_: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
      const base = basePosRef.current[node.id];
      if (!base) return;
      if (dragStartPosRef.current) {
        if (Math.hypot(node.position.x - dragStartPosRef.current.x, node.position.y - dragStartPosRef.current.y) > 5) {
          didDragMoveRef.current = true;
        }
      }
      const now = performance.now();
      const last = lastSampleRef.current;
      if (last && now - last.t > 0) {
        const scale = 16.6667 / Math.max(8, now - last.t);
        const vx = Math.max(-26, Math.min(26, (node.position.x - last.x) * scale));
        const vy = Math.max(-26, Math.min(26, (node.position.y - last.y) * scale));
        velRef.current[node.id] = { x: vx * 0.6, y: vy * 0.6 };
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
      if (didDragMoveRef.current) {
        lastDragEndAtRef.current = performance.now();
      }
      draggingIdRef.current = null;
      setDraggingId(null);
      dragStartPosRef.current = null;
      lastSampleRef.current = null;
      if (base) {
        const rawOff = { x: node.position.x - base.x, y: node.position.y - base.y };
        const vel = velRef.current[node.id] ?? { x: 0, y: 0 };
        const glideX = springEnabledRef.current && !prefersReducedMotion() ? vel.x * 3.4 : 0;
        const glideY = springEnabledRef.current && !prefersReducedMotion() ? vel.y * 3.4 : 0;
        const separated = separateOverlap(node.id, { x: rawOff.x + glideX, y: rawOff.y + glideY });
        offsetsRef.current[node.id] = rawOff;
        if (Math.hypot(separated.x, separated.y) > 0.75) {
          anchorsRef.current[node.id] = separated;
        } else {
          delete anchorsRef.current[node.id];
        }
        saveOffsets(storageKeyRef.current, anchorsRef.current);
        emitMoved(offsetsRef.current);
      }
      startLoop();
    },
    [emitMoved, separateOverlap, startLoop],
  );

  const wasJustDragged = useCallback(() => performance.now() - lastDragEndAtRef.current < 160, []);

  const resetNode = useCallback(
    (id: string) => {
      if (!anchorsRef.current[id] && !offsetsRef.current[id]) return;
      delete anchorsRef.current[id];
      saveOffsets(storageKeyRef.current, anchorsRef.current);
      if (prefersReducedMotion()) {
        delete offsetsRef.current[id];
        delete velRef.current[id];
        emitMoved(offsetsRef.current);
        pushImperative(offsetsRef.current, null);
        return;
      }
      startLoop();
    },
    [emitMoved, pushImperative, startLoop],
  );

  const resetLayout = useCallback(() => {
    draggingIdRef.current = null;
    setDraggingId(null);
    lastSampleRef.current = null;
    anchorsRef.current = {};
    saveOffsets(storageKeyRef.current, {});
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
    draggingId,
    hasMoved: movedIds.size > 0,
    applyOffset,
    resetNode,
    resetLayout,
    wasJustDragged,
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop,
  };
}
