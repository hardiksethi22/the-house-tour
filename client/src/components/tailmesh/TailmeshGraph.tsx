import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  Position,
  ReactFlow,
  useNodesState,
  useReactFlow,
  useViewportStore,
  type Edge,
  type EdgeMouseHandler,
  type EdgeProps,
  type FitViewOptions,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  Compass,
  Expand,
  Globe,
  KeyRound,
  Network,
  RotateCcw,
  Shield,
  ShieldOff,
  ShieldQuestion,
  Shrink,
  Waves,
  Waypoints,
} from 'lucide-react';
import type {
  TailmeshEdge,
  TailmeshPeer,
  TailmeshSnapshot,
  TailmeshSubnetZone,
} from '../../../../shared/types';
import { usePrivacy } from '../../utils/privacy';
import { useSpringGraph } from '../../hooks/useSpringGraph';
import { canvasAspectRatio } from './graphLayout';
import { CARD_H, CARD_W, HEADER_H, layoutMesh, type MeshEdgeLabel } from './meshLayout';

interface PeerNodeData extends Record<string, unknown> {
  peer: TailmeshPeer;
  isOrigin: boolean;
  isSelected: boolean;
  dimmed: boolean;
  onSelect: (peer: TailmeshPeer) => void;
}

interface SubnetNodeData extends Record<string, unknown> {
  zone: TailmeshSubnetZone;
  dimmed: boolean;
}

interface ZoneHeaderData extends Record<string, unknown> {
  title: string;
  online: number;
  total: number;
  toneClass: string;
}

interface MeshEdgeData extends Record<string, unknown> {
  meshEdge: TailmeshEdge;
  path: string;
  label?: MeshEdgeLabel;
  moved?: boolean;
  dimmed: boolean;
  dragActive?: boolean;
  isSelected: boolean;
  onSelect?: (edge: TailmeshEdge) => void;
}

const HIDDEN_HANDLE = '!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none';

function isKeyExpiringSoon(keyExpiry?: string): boolean {
  if (!keyExpiry) return false;
  const ts = Date.parse(keyExpiry);
  if (Number.isNaN(ts)) return false;
  return ts - Date.now() < 14 * 86400_000;
}

const ZoneHeaderNode: React.FC<NodeProps<Node<ZoneHeaderData>>> = ({ data }) => (
  <div
    style={{ width: CARD_W, height: HEADER_H }}
    className="pointer-events-none flex items-center justify-between gap-3 border-b border-white/[0.08] px-1 pb-1"
  >
    <span className={`truncate text-[11px] font-semibold uppercase tracking-wide ${data.toneClass}`}>
      {data.title}
    </span>
    <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[11px] ink-3">
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${data.online > 0 ? 'bg-emerald-400' : 'bg-zinc-600'}`}
      />
      {data.online}/{data.total}
      <span className="sr-only"> online</span>
    </span>
  </div>
);

const TailmeshPeerNode: React.FC<NodeProps<Node<PeerNodeData>>> = ({ data, dragging }) => {
  const privacy = usePrivacy();
  const { peer, isOrigin, isSelected, dimmed, onSelect } = data;
  const dispName = privacy.redactHostName(peer.nodeId || peer.id, peer.hostName);
  const dispIp = privacy.redactIp(peer.tailscaleIp);
  const expiringSoon = !peer.expiryDisabled && isKeyExpiringSoon(peer.keyExpiry);

  const transportLabel = !peer.online
    ? 'Offline'
    : peer.connectionType === 'self'
      ? 'Self'
      : peer.connectionType === 'derp'
        ? `DERP${peer.relay ? ` · ${privacy.redactRelay(peer.relay)}` : ''}`
        : 'Direct';

  const transportClass = !peer.online
    ? 'surface-chip ink-3'
    : peer.connectionType === 'derp'
      ? 'pill-warn'
      : peer.connectionType === 'direct'
        ? 'pill-ok'
        : 'badge-sky';

  const [firstTag, ...moreTags] = peer.tags;
  const routesSubnets = peer.approvedRoutes.length > 0;

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      onClick={() => onSelect(peer)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(peer);
        }
      }}
      style={{ width: CARD_W, height: CARD_H }}
      className={`liquid-glass group relative flex select-none flex-col rounded-2xl p-3 transition-[opacity,border-color] duration-150 ease-[var(--ease-out)] ${
        dragging
          ? 'cursor-grabbing'
          : 'cursor-grab [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--surface-border-strong)]'
      } ${
        dimmed ? 'opacity-35' : !peer.online ? 'opacity-70' : ''
      } ${isSelected ? 'ring-2 ring-[var(--focus-ring)] border-[var(--surface-border-strong)]' : ''}`}
    >
      <Handle type="target" position={Position.Left} className={HIDDEN_HANDLE} />
      <Handle type="source" position={Position.Right} className={HIDDEN_HANDLE} />

      <div className="flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          className={`h-2 w-2 shrink-0 rounded-full ${peer.online ? 'bg-emerald-400' : 'bg-zinc-600'}`}
        />
        <span className="truncate text-[13px] font-semibold leading-[18px] ink-1" title={dispName}>
          {dispName}
        </span>
        {peer.online && peer.connectionType !== 'self' && peer.latencyMs !== undefined && (
          <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums ink-3">
            {Math.round(peer.latencyMs)} ms
          </span>
        )}
      </div>
      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 font-mono text-[11px] leading-4 ink-3">
        <span className="truncate">{dispIp}</span>
        <span aria-hidden="true">·</span>
        <span className="shrink-0 uppercase">{peer.os}</span>
      </div>

      <div className="mt-2 flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
        <span className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${transportClass}`}>
          {transportLabel}
        </span>
        {firstTag && (
          <span className="badge-lavender min-w-0 truncate rounded-md border px-1.5 py-0.5 font-mono text-[11px]" title={peer.tags.join(', ')}>
            {firstTag}
          </span>
        )}
        {moreTags.length > 0 && (
          <span className="shrink-0 font-mono text-[11px] ink-3" title={moreTags.join(', ')}>
            +{moreTags.length}
          </span>
        )}
      </div>

      <div className="mt-auto flex min-w-0 items-center gap-2.5 overflow-hidden whitespace-nowrap text-[11px] leading-4">
        {isOrigin && (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-emerald-200">
            <Compass aria-hidden="true" className="h-3 w-3" />
            Origin
          </span>
        )}
        {routesSubnets && (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-amber-200">
            <Waypoints aria-hidden="true" className="h-3 w-3" />
            Subnet router
          </span>
        )}
        {peer.exitNodeOption && (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-sky-200">
            <Globe aria-hidden="true" className="h-3 w-3" />
            Exit node
          </span>
        )}
        {expiringSoon ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-amber-300">
            <KeyRound aria-hidden="true" className="h-3 w-3" />
            Key expiring
          </span>
        ) : peer.expiryDisabled ? (
          <span className="inline-flex shrink-0 items-center gap-1 ink-3">
            <KeyRound aria-hidden="true" className="h-3 w-3" />
            No expiry
          </span>
        ) : null}
      </div>
    </div>
  );
};

const TailmeshSubnetNode: React.FC<NodeProps<Node<SubnetNodeData>>> = ({ data, dragging }) => {
  const privacy = usePrivacy();
  const { zone, dimmed } = data;
  return (
    <div
      style={{ width: CARD_W, height: CARD_H }}
      className={`liquid-glass-subtle flex select-none flex-col rounded-2xl border border-dashed border-amber-400/35 p-3 transition-opacity duration-150 ease-[var(--ease-out)] ${
        dragging ? 'cursor-grabbing' : 'cursor-grab'
      } ${
        dimmed ? 'opacity-35' : ''
      }`}
    >
      <Handle type="target" position={Position.Left} className={HIDDEN_HANDLE} />
      <Handle type="source" position={Position.Right} className={HIDDEN_HANDLE} />
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold leading-[18px] ink-2">
          <Network aria-hidden="true" className="h-3.5 w-3.5 text-amber-300" />
          LAN subnet
        </span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
            zone.approved ? 'pill-ok' : 'pill-warn'
          }`}
        >
          {zone.approved ? 'Approved' : 'Pending'}
        </span>
      </div>
      <div className="mt-2 truncate font-mono text-[13px] font-semibold ink-1">
        {privacy.redactText(zone.cidr)}
      </div>
      <div className="mt-auto flex min-w-0 items-center gap-1 text-[11px] leading-4 ink-3">
        <Waypoints aria-hidden="true" className="h-3 w-3 shrink-0 text-amber-300/80" />
        <span className="truncate">
          via {privacy.redactHostName(zone.routerNodeId || zone.routerPeerId, zone.routerName)}
        </span>
      </div>
    </div>
  );
};

const TailmeshEdgeRenderer: React.FC<EdgeProps<Edge<MeshEdgeData>>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
}) => {
  const privacy = usePrivacy();
  const meshEdge = data?.meshEdge;
  if (!meshEdge || !data) return null;
  const isBlocked = meshEdge.kind === 'isolation-blocked';
  const isSubnet = meshEdge.kind === 'subnet';
  const isDerp = meshEdge.connectionType === 'derp';
  const label = data.label;

  let renderPath = data.path;
  let labelX = label?.x ?? 0;
  let labelY = label?.y ?? 0;
  if (data.moved) {
    const goRight = sourceX <= targetX;
    const [livePath, liveX, liveY] = getBezierPath({
      sourceX,
      sourceY,
      targetX,
      targetY,
      sourcePosition: goRight ? Position.Right : Position.Left,
      targetPosition: goRight ? Position.Left : Position.Right,
      curvature: 0.32,
    });
    renderPath = livePath;
    labelX = liveX;
    labelY = liveY;
  }

  const stroke = isBlocked ? '#fb7185' : isSubnet ? '#e5b95c' : isDerp ? '#fbbf24' : '#34d399';
  const markerKey = isBlocked
    ? 'tm-arrow-blocked'
    : isSubnet
      ? 'tm-arrow-subnet'
      : isDerp
        ? 'tm-arrow-derp'
        : 'tm-arrow-direct';
  const dash = isBlocked ? '5 4' : isDerp ? '6 4' : isSubnet ? '3 4' : undefined;
  const fullLabel = privacy.redactText(meshEdge.label);
  const chipText = label ? privacy.redactText(label.text) : '';
  // The accessible name must contain the visible (possibly shortened) chip text.
  const chipName = fullLabel.includes(chipText) ? fullLabel : `${chipText} (${fullLabel})`;

  return (
    <>
      <BaseEdge
        id={id}
        path={renderPath}
        markerEnd={`url(#${markerKey})`}
        interactionWidth={14}
        style={{
          stroke,
          strokeWidth: data.isSelected || data.dragActive ? 3 : 2,
          strokeDasharray: dash,
          opacity: data.dimmed ? 0.14 : data.isSelected || data.dragActive ? 1 : 0.85,
          transition: 'opacity 140ms var(--ease-out)',
        }}
      />
      {label && (
        <EdgeLabelRenderer>
          <button
            type="button"
            onClick={() => data.onSelect?.(meshEdge)}
            aria-label={`${chipName}${meshEdge.conditional ? ', conditional' : ''}. Show connection details`}
            title={
              meshEdge.conditional
                ? `${fullLabel} — allowed only when runtime conditions are met (for example a device posture check)`
                : fullLabel
            }
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'all',
            }}
            className={`mesh-chip nodrag nopan inline-flex h-6 items-center whitespace-nowrap rounded-full border px-2.5 font-mono text-[11px] font-medium shadow-sm cursor-pointer transition ${
              isBlocked
                ? 'pill-err'
                : isDerp
                  ? 'pill-warn'
                  : 'edge-label-pill hover:border-[var(--surface-border-strong)]'
            } ${data.isSelected ? 'ring-2 ring-[var(--focus-ring)]' : ''}`}
          >
            {isBlocked && <ShieldOff aria-hidden="true" className="mr-1 h-2.5 w-2.5" />}
            {!isBlocked && meshEdge.ruleType === 'grant' && (
              <Shield aria-hidden="true" className="mr-1 h-2.5 w-2.5 text-emerald-300" />
            )}
            {chipText}
            {meshEdge.conditional && <ShieldQuestion aria-hidden="true" className="ml-1 h-3 w-3 text-amber-300" />}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

// Invisible 1px nodes placed at the outer reach of arcs and gutter lanes, so
// fitView (which only measures nodes) keeps curved edges inside the canvas.
const SpacerNode: React.FC = () => <div aria-hidden="true" className="h-px w-px pointer-events-none" />;

const CARD_SIZE = { width: CARD_W, height: CARD_H };
const HEADER_SIZE = { width: CARD_W, height: HEADER_H };
const SPACER_SIZE = { width: 1, height: 1 };

const nodeTypes = {
  tailmeshSpacer: SpacerNode,
  tailmeshZoneHeader: ZoneHeaderNode,
  tailmeshPeer: TailmeshPeerNode,
  tailmeshSubnet: TailmeshSubnetNode,
};

const edgeTypes = {
  tailmeshEdge: TailmeshEdgeRenderer,
};

interface TailmeshGraphProps {
  snapshot: TailmeshSnapshot;
  peers: TailmeshPeer[];
  showSubnetZones: boolean;
  showAclPorts: boolean;
  showBlockedBoundaries: boolean;
  selectedPeerId: string | null;
  selectedEdgeId: string | null;
  onSelectPeer: (peer: TailmeshPeer) => void;
  onSelectEdge: (edge: TailmeshEdge) => void;
  onClearSelection?: () => void;
}

const ZONE_META: Record<
  TailmeshPeer['zone'],
  { title: string; toneClass: string }
> = {
  admin: { title: 'Client & Admin', toneClass: 'text-[#8ab4e8]' },
  'cloud-edge': { title: 'Cloud & Edge', toneClass: 'text-[#a1a6e3]' },
  homeserver: { title: 'Home Vault & Routers', toneClass: 'text-[#dda171]' },
};

// Width of the details panel, which docks to the right edge on sm+ screens.
const INSPECTOR_WIDTH = 448;
// Below this zoom card text stops being comfortably readable.
const MIN_FOCUS_ZOOM = 0.8;
const FOCUS_PAD_X = 56;
const FOCUS_PAD_Y = 40;

const SpringPositionBridge: React.FC<{
  register: (fn: ((positions: Record<string, { x: number; y: number }>) => void) | null) => void;
}> = ({ register }) => {
  const { setNodes } = useReactFlow();
  useEffect(() => {
    register((positions) => {
      setNodes((cur) => {
        let changed = false;
        const nextNodes = cur.map((n) => {
          const next = positions[n.id];
          if (!next) return n;
          if (Math.abs(n.position.x - next.x) < 0.05 && Math.abs(n.position.y - next.y) < 0.05) {
            return n;
          }
          changed = true;
          return { ...n, position: next };
        });
        return changed ? nextNodes : cur;
      });
    });
    return () => register(null);
  }, [register, setNodes]);
  return null;
};

// Fits the whole drawing. While something is selected it instead brings the
// lit devices into the part of the canvas the details panel leaves uncovered,
// or, when they would only fit at an unreadable zoom, centres the selection.
const AutoFitView: React.FC<{
  layoutKey: string;
  padding: FitViewOptions['padding'];
  /** Comma-separated ids of the lit devices; empty when nothing is selected. */
  focusKey: string;
  /** Device to centre when the lit devices don't fit legibly. */
  anchorId: string;
  panToFocus: boolean;
  containerRef: React.RefObject<HTMLDivElement | null>;
}> = ({ layoutKey, padding, focusKey, anchorId, panToFocus, containerRef }) => {
  const { fitView, setCenter, getZoom, getNodesBounds } = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const domNode = containerRef.current;
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const duration = reduceMotion ? 0 : 240;
      if (focusKey && panToFocus && domNode && window.matchMedia('(min-width: 640px)').matches) {
        const rect = domNode.getBoundingClientRect();
        const panelLeft = window.innerWidth - Math.min(INSPECTOR_WIDTH, window.innerWidth);
        const covered = Math.max(0, Math.min(rect.width, rect.right - panelLeft));
        const visibleW = rect.width - covered;
        if (visibleW >= 320) {
          const ids = focusKey.split(',');
          const lit = getNodesBounds(ids);
          const fitZoom = Math.min(
            1,
            (visibleW - 2 * FOCUS_PAD_X) / Math.max(1, lit.width),
            (rect.height - 2 * FOCUS_PAD_Y) / Math.max(1, lit.height),
          );
          if (fitZoom >= MIN_FOCUS_ZOOM) {
            void fitView({
              nodes: ids.map((id) => ({ id })),
              padding: {
                top: `${FOCUS_PAD_Y}px`,
                bottom: `${FOCUS_PAD_Y}px`,
                left: `${FOCUS_PAD_X}px`,
                right: `${covered + FOCUS_PAD_X}px`,
              },
              maxZoom: 1,
              duration,
            });
          } else {
            const anchor = getNodesBounds([anchorId || ids[0]]);
            const zoom = Math.min(1, Math.max(MIN_FOCUS_ZOOM, getZoom()));
            // setCenter centres on the whole canvas; shift so the anchor lands
            // in the middle of the uncovered part instead.
            void setCenter(anchor.x + anchor.width / 2 + covered / 2 / zoom, anchor.y + anchor.height / 2, {
              zoom,
              duration,
            });
          }
          return;
        }
      }
      void fitView({ padding, maxZoom: 1, duration });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [fitView, setCenter, getZoom, getNodesBounds, layoutKey, padding, width, height, focusKey, anchorId, panToFocus, containerRef]);
  return null;
};

export const TailmeshGraph: React.FC<TailmeshGraphProps> = ({
  snapshot,
  peers,
  showSubnetZones,
  showAclPorts,
  showBlockedBoundaries,
  selectedPeerId,
  selectedEdgeId,
  onSelectPeer,
  onSelectEdge,
  onClearSelection,
}) => {
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [springEnabled, setSpringEnabled] = useState(true);
  const flowContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = () => setIsNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  const verticalLayout = isNarrow;

  const layout = useMemo(
    () =>
      layoutMesh({
        peers,
        subnetZones: snapshot.subnetZones,
        edges: snapshot.edges,
        originId: snapshot.self?.id ?? peers.find((p) => p.connectionType === 'self')?.id,
        vertical: verticalLayout,
        showSubnetZones,
        showAclPorts,
        showBlocked: showBlockedBoundaries,
        focusPeerId: selectedPeerId,
        focusEdgeId: selectedEdgeId,
      }),
    [
      peers,
      snapshot.subnetZones,
      snapshot.edges,
      snapshot.self?.id,
      verticalLayout,
      showSubnetZones,
      showAclPorts,
      showBlockedBoundaries,
      selectedPeerId,
      selectedEdgeId,
    ],
  );
  const { bounds } = layout;
  const originId = snapshot.self?.id ?? peers.find((p) => p.connectionType === 'self')?.id;

  const basePositions = useMemo(() => {
    const out: Record<string, { x: number; y: number }> = {};
    for (const c of layout.cards) out[c.id] = { x: c.x, y: c.y };
    return out;
  }, [layout.cards]);

  const springEdges = useMemo(
    () => layout.edges.map((e) => ({ source: e.edge.sourcePeerId, target: e.edge.targetPeerId })),
    [layout.edges],
  );

  const springLayoutKey = useMemo(
    () => `${verticalLayout ? 'v' : 'h'}-${showSubnetZones ? 1 : 0}-${peers.map((p) => p.id).join(',')}`,
    [verticalLayout, showSubnetZones, peers],
  );

  const imperativeSetterRef = React.useRef<
    ((positions: Record<string, { x: number; y: number }>) => void) | null
  >(null);
  const registerSetter = useCallback(
    (fn: ((positions: Record<string, { x: number; y: number }>) => void) | null) => {
      imperativeSetterRef.current = fn;
    },
    [],
  );
  const applyPositions = useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      imperativeSetterRef.current?.(positions);
    },
    [],
  );

  const spring = useSpringGraph({
    layoutKey: springLayoutKey,
    persistKey: `tailmesh-${verticalLayout ? 'v' : 'h'}`,
    nodeSize: { w: CARD_W, h: CARD_H },
    basePositions,
    edges: springEdges,
    springEnabled,
    applyPositions,
  });

  const {
    applyOffset,
    movedIds,
    draggingId,
    hasMoved,
    resetNode,
    resetLayout,
    wasJustDragged,
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop,
  } = spring;

  // Every node has a fixed design size, passed as `measured`. React Flow keeps a node's
  // handle bounds across re-renders only when the incoming node already carries
  // `measured`; without it, a refreshed node array that lands between the
  // ResizeObserver callback and React's commit leaves every node hidden with no edges,
  // which happened on roughly 1 in 10 cold loads in Firefox.
  const derivedNodes = useMemo(() => {
    const rfNodes: Array<
      Node<PeerNodeData> | Node<SubnetNodeData> | Node<ZoneHeaderData> | Node<Record<string, unknown>>
    > = [];
    for (const h of layout.headers) {
      rfNodes.push({
        id: h.id,
        type: 'tailmeshZoneHeader',
        position: { x: h.x, y: h.y },
        measured: HEADER_SIZE,
        draggable: false,
        selectable: false,
        focusable: false,
        data: { title: ZONE_META[h.zone].title, online: h.online, total: h.total, toneClass: ZONE_META[h.zone].toneClass },
      });
    }
    for (const c of layout.cards) {
      const dimmed = layout.dimmedCardIds.has(c.id);
      if (c.peer) {
        rfNodes.push({
          id: c.id,
          type: 'tailmeshPeer',
          position: applyOffset(c.id, { x: c.x, y: c.y }),
          measured: CARD_SIZE,
          draggable: true,
          // The card itself is the keyboard target; skip React Flow's wrapper tab stop.
          focusable: false,
          data: {
            peer: c.peer,
            isOrigin: c.peer.id === originId,
            isSelected: selectedPeerId === c.peer.id,
            dimmed,
            onSelect: (peer) => {
              if (wasJustDragged()) return;
              onSelectPeer(peer);
            },
          },
        });
      } else if (c.subnet) {
        rfNodes.push({
          id: c.id,
          type: 'tailmeshSubnet',
          position: applyOffset(c.id, { x: c.x, y: c.y }),
          measured: CARD_SIZE,
          draggable: true,
          data: { zone: c.subnet, dimmed },
        });
      }
    }
    // Invisible corner nodes so fitView, which only measures nodes, keeps every line in view.
    if (Number.isFinite(bounds.minX)) {
      const corners = [
        ['spacer-top-left', bounds.minX, bounds.minY],
        ['spacer-bottom-right', bounds.maxX - 1, bounds.maxY - 1],
      ] as const;
      for (const [id, x, y] of corners) {
        rfNodes.push({
          id,
          type: 'tailmeshSpacer',
          position: { x, y },
          measured: SPACER_SIZE,
          draggable: false,
          selectable: false,
          focusable: false,
          data: {},
        });
      }
    }
    return rfNodes;
  }, [layout, bounds, originId, selectedPeerId, onSelectPeer, applyOffset, wasJustDragged]);

  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<
    Node<PeerNodeData> | Node<SubnetNodeData> | Node<ZoneHeaderData> | Node<Record<string, unknown>>
  >(derivedNodes);

  const prevLayoutKeyRef = React.useRef(springLayoutKey);
  useEffect(() => {
    const layoutChanged = prevLayoutKeyRef.current !== springLayoutKey;
    prevLayoutKeyRef.current = springLayoutKey;
    setRfNodes((cur) => {
      if (layoutChanged || cur.length !== derivedNodes.length) return derivedNodes;
      const posById = new Map(cur.map((n) => [n.id, n.position]));
      return derivedNodes.map((n) => ({
        ...n,
        position: n.draggable ? (posById.get(n.id) ?? n.position) : n.position,
      }));
    });
  }, [derivedNodes, springLayoutKey, setRfNodes]);

  const edges = useMemo(() => {
    const rfEdges: Edge<MeshEdgeData>[] = layout.edges.map((e) => {
      const isDragConnected =
        Boolean(draggingId) && (e.edge.sourcePeerId === draggingId || e.edge.targetPeerId === draggingId);
      const dimmed = draggingId ? !isDragConnected : e.dimmed;
      return {
        id: e.id,
        source: e.edge.sourcePeerId,
        target: e.edge.targetPeerId,
        type: 'tailmeshEdge',
        zIndex: selectedEdgeId === e.id || isDragConnected ? 2 : dimmed ? 0 : 1,
        data: {
          meshEdge: e.edge,
          path: e.path,
          label: e.label,
          moved:
            isDragConnected ||
            movedIds.has(e.edge.sourcePeerId) ||
            movedIds.has(e.edge.targetPeerId),
          dimmed,
          dragActive: isDragConnected,
          isSelected: selectedEdgeId === e.id,
          onSelect: onSelectEdge,
        },
      };
    });
    // Faded lines first so lit ones are drawn on top.
    return rfEdges.sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
  }, [layout, selectedEdgeId, onSelectEdge, movedIds, draggingId]);

  const handleEdgeClick = useCallback<EdgeMouseHandler<Edge<MeshEdgeData>>>(
    (_event, edge) => {
      if (edge.data?.meshEdge) onSelectEdge(edge.data.meshEdge);
    },
    [onSelectEdge],
  );

  const nodeIdsSig = rfNodes.map((n) => n.id).join(',');
  const boundsSig = `${Math.round(bounds.maxX - bounds.minX)}x${Math.round(bounds.maxY - bounds.minY)}`;
  const layoutKey = `${verticalLayout ? 'v' : 'h'}-${isFullscreen ? 'fs' : 'inline'}-${boundsSig}-${nodeIdsSig}`;
  // Side padding keeps the drawing clear of the zoom controls in the bottom-left corner.
  const fitPadding = useMemo<FitViewOptions['padding']>(
    () => (verticalLayout ? 0.04 : { x: '56px', y: 0.06 }),
    [verticalLayout],
  );
  // On phones the inline graph is a tall, static diagram so the page scrolls
  // normally; fullscreen keeps pan and zoom.
  const staticCanvas = verticalLayout && !isFullscreen;
  const focusKey =
    selectedPeerId || selectedEdgeId
      ? layout.cards
          .filter((c) => !layout.dimmedCardIds.has(c.id))
          .map((c) => c.id)
          .join(',')
      : '';
  const aspectRatio = canvasAspectRatio(bounds, verticalLayout ? 300 : 960);

  const canvasNode = (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-[75] flex flex-col h-dvh w-screen bg-[var(--bg-canvas)] overflow-hidden'
          : 'flow-canvas relative overflow-hidden rounded-2xl'
      }
    >
      {/* Frosted Canvas Chrome Bar: Legend + Fullscreen kept clear of mesh nodes */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--surface-panel-header)] backdrop-blur-md px-3 py-2 ${
          isFullscreen ? 'pt-[max(0.5rem,env(safe-area-inset-top,0px))]' : ''
        }`}
      >
        <div
          aria-label="Mesh connection legend"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium ink-2"
        >
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 rounded bg-emerald-400" />
            Direct
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 border-t-2 border-dashed border-amber-400" />
            DERP
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 border-t-2 border-dashed border-rose-400" />
            Blocked
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 border-t-2 border-dotted border-amber-500" />
            Subnet
          </span>
          <span className="inline-flex items-center gap-1.5">
            <ShieldQuestion aria-hidden="true" className="h-3 w-3 text-amber-300" />
            Conditional
          </span>
        </div>

        <div className="flex items-center gap-2">
        <span className="hidden text-[11px] ink-3 xl:inline mr-1">
          {selectedPeerId || selectedEdgeId
            ? 'Showing the selected links · click empty space or Esc for all'
            : 'Drag nodes freely or click to trace links'}
        </span>
        {!staticCanvas && (
          <>
            <button
              type="button"
              aria-pressed={springEnabled}
              onClick={() => setSpringEnabled((v) => !v)}
              title="Toggle springy connected node physics while dragging"
              className={`inline-flex min-h-[30px] items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer shrink-0 transition ${
                springEnabled ? 'liquid-pill ink-1' : 'surface-chip ink-3 hover:ink-1'
              }`}
            >
              <Waves className="w-3 h-3" />
              <span>Spring</span>
            </button>
            {hasMoved && (
              <button
                type="button"
                onClick={resetLayout}
                title="Spring nodes back to default layout"
                className="surface-chip inline-flex min-h-[30px] items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer shrink-0 transition"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
          </>
        )}
        <button
          type="button"
          onClick={() => setIsFullscreen((v) => !v)}
          aria-pressed={isFullscreen}
          aria-label={isFullscreen ? 'Exit Fullscreen Graph' : 'Open Fullscreen Graph'}
          title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Open Fullscreen Graph'}
          className="surface-chip inline-flex min-h-[30px] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ink-1 cursor-pointer shrink-0"
        >
          {isFullscreen ? (
            <>
              <Shrink className="w-3.5 h-3.5" />
              <span>Exit</span>
            </>
          ) : (
            <>
              <Expand className="w-3.5 h-3.5" />
              <span>Fullscreen</span>
            </>
          )}
        </button>
        </div>
      </div>

      {/* Interactive Canvas: sized to the drawing's aspect ratio so it opens readable, without dead space */}
      <div
        ref={flowContainerRef}
        className={
          isFullscreen
            ? 'relative flex-1 min-h-0'
            : verticalLayout
              ? 'relative w-full min-h-[320px] max-h-[2400px]'
              : 'relative w-full min-h-[340px] max-h-[calc(100dvh-230px)]'
        }
        style={isFullscreen ? undefined : { aspectRatio }}
      >

        {/* Directional Arrowheads */}
        <svg className="absolute h-0 w-0 pointer-events-none" aria-hidden="true">
          <defs>
            {[
              { id: 'tm-arrow-direct', fill: '#34d399' },
              { id: 'tm-arrow-derp', fill: '#fbbf24' },
              { id: 'tm-arrow-blocked', fill: '#fb7185' },
              { id: 'tm-arrow-subnet', fill: '#e5b95c' },
            ].map((m) => (
              <marker
                key={m.id}
                id={m.id}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill={m.fill} />
              </marker>
            ))}
          </defs>
        </svg>

        <ReactFlow
          nodes={rfNodes}
          edges={edges}
          onNodesChange={onNodesChange}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          nodesConnectable={false}
          nodesDraggable={!staticCanvas}
          onNodeDragStart={handleNodeDragStart}
          onNodeDrag={handleNodeDrag}
          onNodeDragStop={handleNodeDragStop}
          onNodeDoubleClick={(_, node) => resetNode(node.id)}
          onEdgeClick={handleEdgeClick}
          onPaneClick={onClearSelection}
          className="tailmesh-flow"
          preventScrolling={isFullscreen}
          panOnDrag={!staticCanvas}
          zoomOnScroll={!staticCanvas}
          zoomOnPinch={!staticCanvas}
          zoomOnDoubleClick={!staticCanvas}
          fitView
          fitViewOptions={{ padding: fitPadding, maxZoom: 1 }}
          minZoom={0.2}
          maxZoom={1.5}
          proOptions={{ hideAttribution: true }}
        >
          <SpringPositionBridge register={registerSetter} />
          <AutoFitView
            layoutKey={layoutKey}
            padding={fitPadding}
            focusKey={focusKey}
            anchorId={selectedPeerId ?? ''}
            panToFocus={!staticCanvas}
            containerRef={flowContainerRef}
          />
          <Background color="rgba(255,255,255,0.06)" gap={24} size={1} />
          {!staticCanvas && <Controls showInteractive={false} />}
        </ReactFlow>
      </div>
    </div>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return createPortal(canvasNode, document.body);
  }
  return canvasNode;
};
