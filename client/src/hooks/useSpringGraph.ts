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

const SUBSTEP_MS = 1000 / 240;
const SUBSTEP_S = SUBSTEP_MS / 1000;
const MAX_FRAME_MS = 50;
// Critically-tuned damped spring (ζ = 0.80, ωn = 18 rad/s):
// ~1.5% subtle overshoot, settles cleanly in ~350–400ms with zero multi-oscillation jitter.
const OMEGA_N = 18;
const DAMPING_RATIO = 0.8;
const SPRING_K = OMEGA_N * OMEGA_N; // 324 s^-2
const SPRING_C = 2 * DAMPING_RATIO * OMEGA_N; // 28.8 s^-1
const NEIGHBOR_PULL_RATIO = 0.45;
const MAX_VEL_PX_S = 1800;
const VELOCITY_WINDOW_MS = 80;
const PUSH_EPSILON_PX = 0.02;
const SETTLE_SPEED_PX_S = 6;
const SETTLE_DIST_PX = 0.2;

function finiteOrZero(n: unknown): number {
  return typeof n === 'number' && Number.isFinite(n) ? n : 0;
}

function sanitizeXY(v?: Partial<OffsetXY> | null): OffsetXY {
  return { x: finiteOrZero(v?.x), y: finiteOrZero(v?.y) };
}

function clampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-MAX_VEL_PX_S, Math.min(MAX_VEL_PX_S, v));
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
  const lastPushedRef = useRef<Record<string, OffsetXY>>({});
  const draggingIdRef = useRef<string | null>(null);
  const dragStartPosRef = useRef<OffsetXY | null>(null);
  const didDragMoveRef = useRef(false);
  const lastDragEndAtRef = useRef(0);
  const samplesRef = useRef<Array<{ x: number; y: number; t: number }>>([]);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const accumMsRef = useRef(0);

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
      if (Number.isFinite(off.x) && Number.isFinite(off.y) && Math.hypot(off.x, off.y) > 0.75) {
        moved.add(id);
      }
    }
    const sig = Array.from(moved).sort().join(',');
    if (sig !== movedSigRef.current) {
      movedSigRef.current = sig;
      setMovedIds(moved);
    }
  }, []);

  const pushImperative = useCallback(
    (nextOffsets: Record<string, OffsetXY>, excludeId?: string | null, force = false) => {
      const setter = applyRef.current;
      if (!setter) return;
      const bases = basePosRef.current;
      const prevPushed = lastPushedRef.current;
      const batch: Record<string, OffsetXY> = {};
      let changed = false;

      for (const [id, rawBase] of Object.entries(bases)) {
        if (id === excludeId) continue;
        const base = sanitizeXY(rawBase);
        const off = sanitizeXY(nextOffsets[id]);
        const target = { x: base.x + off.x, y: base.y + off.y };
        batch[id] = target;
        const prev = prevPushed[id];
        if (
          force ||
          !prev ||
          Math.abs(prev.x - target.x) >= PUSH_EPSILON_PX ||
          Math.abs(prev.y - target.y) >= PUSH_EPSILON_PX
        ) {
          changed = true;
        }
      }

      if (!changed) return;
      for (const [id, pos] of Object.entries(batch)) {
        prevPushed[id] = pos;
      }
      setter(batch);
    },
    [],
  );

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    lastFrameRef.current = null;
    accumMsRef.current = 0;
  }, []);

  const stepSprings = useCallback((stepS: number): { energy: number } => {
    const curOffsets = offsetsRef.current;
    const curVel = velRef.current;
    const anchors = anchorsRef.current;
    const curDraggingId = draggingIdRef.current;
    const springOn = springEnabledRef.current;
    const adj = adjacencyRef.current;
    const draggedNeighbors = curDraggingId && springOn ? adj.get(curDraggingId) : undefined;

    const ids = new Set<string>([
      ...Object.keys(anchors),
      ...Object.keys(curOffsets),
      ...Object.keys(curVel),
    ]);
    if (draggedNeighbors) {
      draggedNeighbors.forEach((n) => ids.add(n));
    }

    const dragPos = curDraggingId ? sanitizeXY(curOffsets[curDraggingId]) : { x: 0, y: 0 };
    const dragAnchor = curDraggingId ? sanitizeXY(anchors[curDraggingId]) : { x: 0, y: 0 };
    const dragDx = dragPos.x - dragAnchor.x;
    const dragDy = dragPos.y - dragAnchor.y;

    let energy = 0;

    for (const id of ids) {
      if (id === curDraggingId) continue;

      const rawPos = curOffsets[id];
      const rawVel = curVel[id];
      const rawAnchor = anchors[id];

      const pos = sanitizeXY(rawPos);
      const vel = sanitizeXY(rawVel);
      const anchor = sanitizeXY(rawAnchor);

      if (rawAnchor && (!Number.isFinite(rawAnchor.x) || !Number.isFinite(rawAnchor.y))) {
        anchors[id] = anchor;
      }

      const isTugged = Boolean(draggedNeighbors?.has(id));
      const targetX = isTugged ? anchor.x + dragDx * NEIGHBOR_PULL_RATIO : anchor.x;
      const targetY = isTugged ? anchor.y + dragDy * NEIGHBOR_PULL_RATIO : anchor.y;

      const ax = SPRING_K * (targetX - pos.x) - SPRING_C * vel.x;
      const ay = SPRING_K * (targetY - pos.y) - SPRING_C * vel.y;

      let vx = clampSpeed(vel.x + ax * stepS);
      let vy = clampSpeed(vel.y + ay * stepS);
      let nx = pos.x + vx * stepS;
      let ny = pos.y + vy * stepS;

      if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(vx) || !Number.isFinite(vy)) {
        nx = anchor.x;
        ny = anchor.y;
        vx = 0;
        vy = 0;
      }

      const speed = Math.hypot(vx, vy);
      const dist = Math.hypot(targetX - nx, targetY - ny);
      const nodeEnergy = Number.isFinite(speed + dist) ? speed + dist : 0;

      if (speed < SETTLE_SPEED_PX_S && dist < SETTLE_DIST_PX) {
        nx = targetX;
        ny = targetY;
        vx = 0;
        vy = 0;
      } else {
        energy += nodeEnergy;
      }

      if (Math.hypot(nx, ny) < 0.15 && Math.hypot(targetX, targetY) < 0.15 && speed < SETTLE_SPEED_PX_S) {
        delete curOffsets[id];
        delete curVel[id];
      } else {
        curOffsets[id] = { x: nx, y: ny };
        if (vx === 0 && vy === 0) delete curVel[id];
        else curVel[id] = { x: vx, y: vy };
      }
    }

    return { energy: Number.isFinite(energy) ? energy : 0 };
  }, []);

  const startLoop = useCallback(() => {
    if (rafRef.current !== null || typeof window === 'undefined') return;
    if (prefersReducedMotion()) {
      const snapped: Record<string, OffsetXY> = {};
      for (const [id, rawAnchor] of Object.entries(anchorsRef.current)) {
        const anchor = sanitizeXY(rawAnchor);
        if (Math.hypot(anchor.x, anchor.y) > 0.5) snapped[id] = anchor;
      }
      offsetsRef.current = snapped;
      velRef.current = {};
      pushImperative(snapped, draggingIdRef.current);
      emitMoved(snapped);
      return;
    }

    const tick = (now: number) => {
      // Avoid a first-frame phantom step when lastFrameRef is unset.
      if (lastFrameRef.current === null) {
        lastFrameRef.current = now;
        rafRef.current = window.requestAnimationFrame(tick);
        return;
      }

      const rawDtMs = now - lastFrameRef.current;
      lastFrameRef.current = now;
      const frameDtMs = Number.isFinite(rawDtMs) && rawDtMs > 0 ? Math.min(MAX_FRAME_MS, rawDtMs) : 0;
      accumMsRef.current += frameDtMs;

      let energy = 0;
      let stepped = false;
      while (accumMsRef.current >= SUBSTEP_MS) {
        energy = stepSprings(SUBSTEP_S).energy;
        accumMsRef.current -= SUBSTEP_MS;
        stepped = true;
      }

      if (stepped) {
        pushImperative(offsetsRef.current, draggingIdRef.current);
        // Only updates React when the boolean movedIds membership changes (never per-frame while moving).
        emitMoved(offsetsRef.current);
      }

      if (!stepped || energy > 0.25) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
        lastFrameRef.current = null;
        accumMsRef.current = 0;
        emitMoved(offsetsRef.current);
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
  }, [emitMoved, pushImperative, stepSprings]);

  // Reload saved offsets whenever layoutKey changes and push them immediately.
  const prevLayoutKeyRef = useRef(layoutKey);
  useEffect(() => {
    if (prevLayoutKeyRef.current === layoutKey) return;
    prevLayoutKeyRef.current = layoutKey;
    stopLoop();
    const saved = loadSavedOffsets(storageKeyRef.current);
    draggingIdRef.current = null;
    setDraggingId(null);
    samplesRef.current = [];
    offsetsRef.current = { ...saved };
    anchorsRef.current = { ...saved };
    velRef.current = {};
    lastPushedRef.current = {};
    movedSigRef.current = '';
    pushImperative(saved, null, true);
    emitMoved(saved);
  }, [layoutKey, stopLoop, emitMoved, pushImperative]);

  useEffect(() => () => stopLoop(), [stopLoop]);

  const separateOverlap = useCallback((id: string, target: OffsetXY): OffsetXY => {
    const size = nodeSizeRef.current;
    const bases = basePosRef.current;
    const rawMyBase = bases[id];
    const safeTarget = sanitizeXY(target);
    if (!size || !rawMyBase) return safeTarget;
    const myBase = sanitizeXY(rawMyBase);
    let outX = safeTarget.x;
    let outY = safeTarget.y;
    const pad = 18;
    const minW = size.w + pad;
    const minH = size.h + pad;

    for (const [otherId, rawOtherBase] of Object.entries(bases)) {
      if (otherId === id) continue;
      const otherBase = sanitizeXY(rawOtherBase);
      const otherOff = sanitizeXY(anchorsRef.current[otherId] ?? offsetsRef.current[otherId]);
      const dx = myBase.x + outX - (otherBase.x + otherOff.x);
      const dy = myBase.y + outY - (otherBase.y + otherOff.y);
      const overlapX = minW - Math.abs(dx);
      const overlapY = minH - Math.abs(dy);
      if (overlapX > 0 && overlapY > 0) {
        if (overlapX < overlapY) outX += (dx >= 0 ? 1 : -1) * overlapX;
        else outY += (dy >= 0 ? 1 : -1) * overlapY;
      }
    }
    return sanitizeXY({ x: outX, y: outY });
  }, []);

  const recordSample = useCallback((x: number, y: number, now: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(now)) return;
    const samples = samplesRef.current;
    samples.push({ x, y, t: now });
    const cutoff = now - VELOCITY_WINDOW_MS;
    while (samples.length > 1 && samples[0].t < cutoff) {
      samples.shift();
    }
    if (samples.length > 12) {
      samples.splice(0, samples.length - 12);
    }
  }, []);

  const computeReleaseVelocity = useCallback((now: number): OffsetXY => {
    const samples = samplesRef.current;
    if (samples.length < 2) return { x: 0, y: 0 };
    const latest = samples[samples.length - 1];
    // Expire velocity if pointer stayed idle beyond the sampling window before release.
    if (now - latest.t > VELOCITY_WINDOW_MS) return { x: 0, y: 0 };
    const cutoff = now - VELOCITY_WINDOW_MS;
    const valid = samples.filter((s) => s.t >= cutoff);
    if (valid.length < 2) return { x: 0, y: 0 };
    const oldest = valid[0];
    const dtMs = latest.t - oldest.t;
    if (dtMs <= 0) return { x: 0, y: 0 };
    const dtS = dtMs / 1000;
    return {
      x: clampSpeed((latest.x - oldest.x) / dtS),
      y: clampSpeed((latest.y - oldest.y) / dtS),
    };
  }, []);

  const handleNodeDragStart = useCallback(
    (_: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
      const pos = sanitizeXY(node.position);
      const now = performance.now();
      draggingIdRef.current = node.id;
      setDraggingId(node.id);
      dragStartPosRef.current = pos;
      didDragMoveRef.current = false;
      // Immediately kill any in-flight momentum when catching a node mid-flight.
      velRef.current[node.id] = { x: 0, y: 0 };
      samplesRef.current = [{ x: pos.x, y: pos.y, t: now }];
      const rawBase = basePosRef.current[node.id];
      if (rawBase && !anchorsRef.current[node.id]) {
        const base = sanitizeXY(rawBase);
        anchorsRef.current[node.id] = { x: pos.x - base.x, y: pos.y - base.y };
      }
    },
    [],
  );

  const handleNodeDrag = useCallback(
    (_: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
      const rawBase = basePosRef.current[node.id];
      if (!rawBase) return;
      const base = sanitizeXY(rawBase);
      const pos = sanitizeXY(node.position);
      if (dragStartPosRef.current) {
        if (Math.hypot(pos.x - dragStartPosRef.current.x, pos.y - dragStartPosRef.current.y) > 5) {
          didDragMoveRef.current = true;
        }
      }
      const now = performance.now();
      recordSample(pos.x, pos.y, now);
      offsetsRef.current[node.id] = { x: pos.x - base.x, y: pos.y - base.y };
      if (springEnabledRef.current && (adjacencyRef.current.get(node.id)?.size ?? 0) > 0) {
        startLoop();
      }
    },
    [recordSample, startLoop],
  );

  const handleNodeDragStop = useCallback(
    (_: React.MouseEvent | MouseEvent | TouchEvent, node: Node) => {
      const now = performance.now();
      const rawBase = basePosRef.current[node.id];
      if (didDragMoveRef.current) {
        lastDragEndAtRef.current = now;
      }
      const releaseVel = computeReleaseVelocity(now);
      draggingIdRef.current = null;
      setDraggingId(null);
      dragStartPosRef.current = null;
      samplesRef.current = [];
      if (rawBase) {
        const base = sanitizeXY(rawBase);
        const pos = sanitizeXY(node.position);
        const rawOff = { x: pos.x - base.x, y: pos.y - base.y };
        // Single clean physical model: settle toward the separated drop anchor and carry release velocity into the spring.
        const separated = separateOverlap(node.id, rawOff);
        offsetsRef.current[node.id] = rawOff;
        if (springEnabledRef.current && !prefersReducedMotion()) {
          velRef.current[node.id] = releaseVel;
        } else {
          delete velRef.current[node.id];
        }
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
    [computeReleaseVelocity, emitMoved, separateOverlap, startLoop],
  );

  const wasJustDragged = useCallback(() => performance.now() - lastDragEndAtRef.current < 160, []);

  const resetNode = useCallback(
    (id: string) => {
      if (!anchorsRef.current[id] && !offsetsRef.current[id]) return;
      delete anchorsRef.current[id];
      delete velRef.current[id];
      saveOffsets(storageKeyRef.current, anchorsRef.current);
      if (prefersReducedMotion()) {
        delete offsetsRef.current[id];
        delete lastPushedRef.current[id];
        emitMoved(offsetsRef.current);
        pushImperative(offsetsRef.current, null, true);
        return;
      }
      startLoop();
    },
    [emitMoved, pushImperative, startLoop],
  );

  const resetLayout = useCallback(() => {
    draggingIdRef.current = null;
    setDraggingId(null);
    samplesRef.current = [];
    anchorsRef.current = {};
    saveOffsets(storageKeyRef.current, {});
    if (prefersReducedMotion()) {
      stopLoop();
      offsetsRef.current = {};
      velRef.current = {};
      lastPushedRef.current = {};
      movedSigRef.current = '';
      setMovedIds(new Set());
      pushImperative({}, null, true);
      return;
    }
    startLoop();
  }, [pushImperative, startLoop, stopLoop]);

  const applyOffset = useCallback((id: string, base: OffsetXY): OffsetXY => {
    const safeBase = sanitizeXY(base);
    const off = offsetsRef.current[id];
    if (!off) return safeBase;
    const safeOff = sanitizeXY(off);
    return { x: safeBase.x + safeOff.x, y: safeBase.y + safeOff.y };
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
