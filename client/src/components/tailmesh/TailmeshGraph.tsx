import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { Compass, Expand, Globe, KeyRound, Network, Shield, ShieldOff, Shrink, Waypoints } from 'lucide-react';
import type {
  TailmeshEdge,
  TailmeshPeer,
  TailmeshSnapshot,
  TailmeshSubnetZone,
} from '../../../../shared/types';
import { usePrivacy } from '../../utils/privacy';
import {
  bezierPeak,
  canvasAspectRatio,
  compactEdgeLabel,
  edgeLabelHalfWidth,
  emptyBounds,
  includeRect,
  type GraphBounds,
} from './graphLayout';

// Approximate rendered sizes, used only to size the canvas around the content.
const PEER_W = 224;
const PEER_H = 104;
const SUBNET_W = 224;
const SUBNET_H = 88;
const HEADER_H = 24;
const LABEL_HALF_H = 14;
const COL_STEP = 344;

interface PeerNodeData extends Record<string, unknown> {
  peer: TailmeshPeer;
  isOrigin: boolean;
  isSelected: boolean;
  onSelect: (peer: TailmeshPeer) => void;
}

interface SubnetNodeData extends Record<string, unknown> {
  zone: TailmeshSubnetZone;
}

interface ZoneHeaderData extends Record<string, unknown> {
  title: string;
  countLabel: string;
  toneClass: string;
}

interface MeshEdgeData extends Record<string, unknown> {
  meshEdge: TailmeshEdge;
  showAclPorts: boolean;
  isSelected: boolean;
  routeMode:
    | 'forward'
    | 'top-arch'
    | 'bottom-arch'
    | 'same-col-left'
    | 'same-col-right'
    | 'side-gutter-right';
  laneOffset: number;
  labelT: number;
  labelOffsetY: number;
  onSelect?: (edge: TailmeshEdge) => void;
}

function isKeyExpiringSoon(keyExpiry?: string): boolean {
  if (!keyExpiry) return false;
  const ts = Date.parse(keyExpiry);
  if (Number.isNaN(ts)) return false;
  return ts - Date.now() < 14 * 86400_000;
}

function cubicBezierPoint(
  t: number,
  p0x: number,
  p0y: number,
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  p3x: number,
  p3y: number,
): { x: number; y: number } {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0x + 3 * mt2 * t * p1x + 3 * mt * t2 * p2x + t2 * t * p3x,
    y: mt2 * mt * p0y + 3 * mt2 * t * p1y + 3 * mt * t2 * p2y + t2 * t * p3y,
  };
}

const ZoneHeaderNode: React.FC<NodeProps<Node<ZoneHeaderData>>> = ({ data }) => (
  <div className="pointer-events-none w-[224px] flex items-center justify-between gap-2 px-1 pb-1 border-b border-white/[0.08]">
    <span className={`truncate text-[11px] font-semibold uppercase tracking-wider ${data.toneClass}`}>
      {data.title}
    </span>
    <span className="shrink-0 whitespace-nowrap font-mono text-[11px] ink-3">{data.countLabel}</span>
  </div>
);

const TailmeshPeerNode: React.FC<NodeProps<Node<PeerNodeData>>> = ({ data }) => {
  const privacy = usePrivacy();
  const { peer, isOrigin, isSelected, onSelect } = data;
  const dispName = privacy.redactHostName(peer.nodeId || peer.id, peer.hostName);
  const dispIp = privacy.redactIp(peer.tailscaleIp);
  const expiringSoon = !peer.expiryDisabled && isKeyExpiringSoon(peer.keyExpiry);

  const transportLabel = !peer.online
    ? 'Offline'
    : peer.connectionType === 'self'
      ? 'Self'
      : peer.connectionType === 'derp'
        ? `DERP${peer.relay ? ` · ${privacy.redactRelay(peer.relay)}` : ''}${peer.latencyMs !== undefined ? ` · ${peer.latencyMs}ms` : ''}`
        : `Direct${peer.latencyMs !== undefined ? ` · ${peer.latencyMs}ms` : ''}`;

  const transportClass = !peer.online
    ? 'surface-chip ink-3'
    : peer.connectionType === 'derp'
      ? 'pill-warn'
      : peer.connectionType === 'direct'
        ? 'pill-ok'
        : 'badge-sky';

  return (
    <div
      onClick={() => onSelect(peer)}
      className={`liquid-glass group relative w-[224px] cursor-pointer rounded-2xl p-3 transition-all duration-200 hover:border-[var(--surface-border-strong)] ${
        !peer.online ? 'opacity-65' : ''
      } ${isSelected ? 'ring-2 ring-[var(--focus-ring)] border-[var(--surface-border-strong)]' : ''}`}
    >
      {/* Distributed Left Handles */}
      <Handle id="left-top" type="target" position={Position.Left} style={{ top: '28%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="left" type="target" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="left-bottom" type="target" position={Position.Left} style={{ top: '72%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="left-src-top" type="source" position={Position.Left} style={{ top: '28%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="left-src" type="source" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="left-src-bottom" type="source" position={Position.Left} style={{ top: '72%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />

      {/* Distributed Right Handles */}
      <Handle id="right-top" type="source" position={Position.Right} style={{ top: '28%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right" type="source" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right-bottom" type="source" position={Position.Right} style={{ top: '72%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right-tgt-top" type="target" position={Position.Right} style={{ top: '28%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right-tgt" type="target" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right-tgt-bottom" type="target" position={Position.Right} style={{ top: '72%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />

      {/* Top & Bottom Skip-Lane Handles */}
      <Handle id="top" type="source" position={Position.Top} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="top-tgt" type="target" position={Position.Top} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="bottom-tgt" type="target" position={Position.Bottom} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />

      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={`h-2 w-2 shrink-0 rounded-full ${peer.online ? 'bg-emerald-400' : 'bg-zinc-600'}`}
          />
          <span className="truncate text-[13px] font-semibold ink-1" title={dispName}>
            {dispName}
          </span>
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] ink-3">
          <span className="truncate">{dispIp}</span>
          <span aria-hidden="true">·</span>
          <span className="shrink-0 uppercase">{peer.os}</span>
        </div>
      </div>

      {/* Transport, Tags & Role Capabilities */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${transportClass}`}>
          {transportLabel}
        </span>
        {isOrigin && (
          <span className="badge-mint inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-semibold">
            <Compass className="w-3 h-3" />
            Origin
          </span>
        )}
        {peer.tags.map((tag) => (
          <span
            key={tag}
            className="badge-lavender rounded-md border px-1.5 py-0.5 font-mono text-[11px]"
          >
            {tag}
          </span>
        ))}
        {peer.approvedRoutes.length > 0 && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-200">
            <Waypoints className="w-3 h-3" />
            Subnet Router
          </span>
        )}
        {peer.exitNodeOption && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-200">
            <Globe className="w-3 h-3" />
            Exit Node
          </span>
        )}
        {peer.expiryDisabled ? (
          <span className="inline-flex items-center gap-1 text-[11px] ink-3">
            <KeyRound className="w-3 h-3" />
            No expiry
          </span>
        ) : expiringSoon ? (
          <span className="pill-warn inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px]">
            <KeyRound className="w-3 h-3" />
            Key expiring
          </span>
        ) : null}
      </div>
    </div>
  );
};

const TailmeshSubnetNode: React.FC<NodeProps<Node<SubnetNodeData>>> = ({ data }) => {
  const privacy = usePrivacy();
  const { zone } = data;
  return (
    <div className="liquid-glass-subtle w-[224px] rounded-2xl border border-dashed border-amber-400/35 p-3">
      <Handle id="left" type="target" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right-tgt" type="target" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="top-tgt" type="target" position={Position.Top} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold ink-2">
          <Network className="w-3.5 h-3.5 text-amber-300" />
          LAN Subnet Zone
        </span>
        <span
          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${
            zone.approved ? 'pill-ok' : 'pill-warn'
          }`}
        >
          {zone.approved ? 'Approved' : 'Pending'}
        </span>
      </div>
      <div className="mt-1.5 font-mono text-xs font-semibold ink-1">
        {privacy.redactText(zone.cidr)}
      </div>
      <div className="mt-0.5 truncate text-[11px] ink-3">
        via {privacy.redactHostName(zone.routerNodeId || zone.routerPeerId, zone.routerName)}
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
  sourcePosition,
  targetPosition,
  data,
}) => {
  const privacy = usePrivacy();
  const meshEdge = data?.meshEdge;
  const isBlocked = meshEdge?.kind === 'isolation-blocked';
  const isSubnet = meshEdge?.kind === 'subnet';
  const isDerp = meshEdge?.connectionType === 'derp';
  const routeMode = data?.routeMode ?? 'forward';
  const laneOffset = data?.laneOffset ?? 0;
  const labelT = data?.labelT ?? 0.5;

  let edgePath: string;
  let labelX: number;
  let labelY: number;

  if (routeMode === 'top-arch') {
    const archY = Math.min(-72, Math.min(sourceY, targetY) - 86) - laneOffset;
    const c1x = sourceX + (targetX - sourceX) * 0.16;
    const c2x = targetX - (targetX - sourceX) * 0.16;
    edgePath = `M ${sourceX} ${sourceY} C ${c1x} ${archY}, ${c2x} ${archY}, ${targetX} ${targetY}`;
    const pt = cubicBezierPoint(labelT, sourceX, sourceY, c1x, archY, c2x, archY, targetX, targetY);
    labelX = pt.x;
    labelY = pt.y + (data?.labelOffsetY ?? 0);
  } else if (routeMode === 'bottom-arch') {
    const archY = Math.max(sourceY, targetY) + 96 + laneOffset;
    const c1x = sourceX + (targetX - sourceX) * 0.16;
    const c2x = targetX - (targetX - sourceX) * 0.16;
    edgePath = `M ${sourceX} ${sourceY} C ${c1x} ${archY}, ${c2x} ${archY}, ${targetX} ${targetY}`;
    const pt = cubicBezierPoint(labelT, sourceX, sourceY, c1x, archY, c2x, archY, targetX, targetY);
    labelX = pt.x;
    labelY = pt.y + (data?.labelOffsetY ?? 0);
  } else if (routeMode === 'same-col-left') {
    const gutterX = Math.min(sourceX, targetX) - 56 - laneOffset;
    edgePath = `M ${sourceX} ${sourceY} C ${gutterX} ${sourceY}, ${gutterX} ${targetY}, ${targetX} ${targetY}`;
    const pt = cubicBezierPoint(labelT, sourceX, sourceY, gutterX, sourceY, gutterX, targetY, targetX, targetY);
    labelX = pt.x;
    labelY = pt.y + (data?.labelOffsetY ?? 0);
  } else if (routeMode === 'same-col-right' || routeMode === 'side-gutter-right') {
    const gutterX = Math.max(sourceX, targetX) + 56 + laneOffset;
    edgePath = `M ${sourceX} ${sourceY} C ${gutterX} ${sourceY}, ${gutterX} ${targetY}, ${targetX} ${targetY}`;
    const pt = cubicBezierPoint(labelT, sourceX, sourceY, gutterX, sourceY, gutterX, targetY, targetX, targetY);
    labelX = pt.x;
    labelY = pt.y + (data?.labelOffsetY ?? 0);
  } else {
    const isVertical = sourcePosition === Position.Top || sourcePosition === Position.Bottom;
    const span = isVertical ? Math.abs(targetY - sourceY) : Math.abs(targetX - sourceX);
    const dist = Math.max(36, span * 0.44);

    const cpFor = (x: number, y: number, pos: Position) => {
      switch (pos) {
        case Position.Left:
          return { x: x - dist, y };
        case Position.Right:
          return { x: x + dist, y };
        case Position.Top:
          return { x, y: y - dist };
        case Position.Bottom:
        default:
          return { x, y: y + dist };
      }
    };

    const cp1 = cpFor(sourceX, sourceY, sourcePosition);
    const cp2 = cpFor(targetX, targetY, targetPosition);
    if (laneOffset !== 0) {
      if (isVertical) {
        cp1.x += laneOffset;
        cp2.x += laneOffset;
      } else {
        cp1.y += laneOffset;
        cp2.y += laneOffset;
      }
    }

    edgePath = `M ${sourceX} ${sourceY} C ${cp1.x} ${cp1.y}, ${cp2.x} ${cp2.y}, ${targetX} ${targetY}`;
    const pt = cubicBezierPoint(labelT, sourceX, sourceY, cp1.x, cp1.y, cp2.x, cp2.y, targetX, targetY);
    labelX = pt.x;
    labelY = pt.y + (data?.labelOffsetY ?? 0);
  }

  const stroke = isBlocked
    ? '#fb7185'
    : isSubnet
      ? '#e5b95c'
      : isDerp
        ? '#fbbf24'
        : '#34d399';
  const markerKey = isBlocked
    ? 'tm-arrow-blocked'
    : isSubnet
      ? 'tm-arrow-subnet'
      : isDerp
        ? 'tm-arrow-derp'
        : 'tm-arrow-direct';

  const dash = isBlocked ? '5 4' : isDerp ? '6 4' : isSubnet ? '3 4' : undefined;
  const showLabel =
    isBlocked ||
    isSubnet ||
    (data?.showAclPorts && Boolean(meshEdge?.label));

  return (
    <>
      <BaseEdge
        key={`${id}-${meshEdge?.connectionType || 'direct'}-${isBlocked ? 'blk' : 'ok'}`}
        id={id}
        path={edgePath}
        markerEnd={`url(#${markerKey})`}
        style={{
          stroke,
          strokeWidth: data?.isSelected ? 3.1 : 2.25,
          strokeDasharray: dash,
          opacity: isBlocked ? 0.95 : 0.92,
        }}
      />
      {showLabel && meshEdge?.label && (
        <EdgeLabelRenderer>
          <button
            type="button"
            onClick={() => data?.onSelect?.(meshEdge)}
            aria-label={`${privacy.redactText(meshEdge.label)}${meshEdge.conditional ? ', conditional' : ''}. Show connection details`}
            title={
              meshEdge.conditional
                ? `${privacy.redactText(meshEdge.label)} — allowed only when runtime conditions are met (for example a device posture check)`
                : privacy.redactText(meshEdge.label)
            }
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'all',
            }}
            className={`inline-flex min-h-6 items-center whitespace-nowrap rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium shadow-sm cursor-pointer transition border ${
              isBlocked
                ? 'pill-err'
                : isDerp
                  ? 'pill-warn'
                  : 'edge-label-pill hover:border-[var(--surface-border-strong)]'
            }`}
          >
            {isBlocked && <ShieldOff className="inline w-2.5 h-2.5 mr-1 -mt-0.5" />}
            {!isBlocked && meshEdge.ruleType === 'grant' && (
              <Shield className="inline w-2.5 h-2.5 mr-1 -mt-0.5 text-emerald-300" />
            )}
            {compactEdgeLabel(privacy.redactText(meshEdge.label))}
            {meshEdge.conditional && <span className="ml-1 opacity-80">· conditional</span>}
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

// Invisible 1px nodes placed at the outer reach of arcs and gutter lanes, so
// fitView (which only measures nodes) keeps curved edges inside the canvas.
const SpacerNode: React.FC = () => <div aria-hidden="true" className="h-px w-px pointer-events-none" />;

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
}

const ZONE_META: Record<
  TailmeshPeer['zone'],
  { title: string; toneClass: string }
> = {
  admin: { title: 'Client & Admin', toneClass: 'text-[#8ab4e8]' },
  'cloud-edge': { title: 'Cloud & Edge', toneClass: 'text-[#a1a6e3]' },
  homeserver: { title: 'Home Vault & Routers', toneClass: 'text-[#dda171]' },
};

const AutoFitOnLayoutChange: React.FC<{ layoutKey: string; padding: number }> = ({
  layoutKey,
  padding,
}) => {
  const { fitView } = useReactFlow();
  const width = useStore((s) => s.width);
  const height = useStore((s) => s.height);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fitView({ padding, maxZoom: 1, duration: 180 });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [fitView, layoutKey, padding, width, height]);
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
}) => {
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 767px)').matches : false,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);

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

  const { nodes, edges, bounds } = useMemo(() => {
    const visiblePeerIds = new Set(peers.map((p) => p.id));
    const originId = snapshot.self?.id ?? peers.find((p) => p.connectionType === 'self')?.id;

    const cols: Record<TailmeshPeer['zone'], TailmeshPeer[]> = {
      admin: [],
      'cloud-edge': [],
      homeserver: [],
    };
    for (const p of peers) {
      cols[p.zone].push(p);
    }

    // Sort online + origin first, offline last so active lines stay in upper clear space
    for (const z of ['admin', 'cloud-edge', 'homeserver'] as const) {
      cols[z].sort((a, b) => {
        if ((a.id === originId) !== (b.id === originId)) return a.id === originId ? -1 : 1;
        if (a.online !== b.online) return a.online ? -1 : 1;
        return a.hostName.localeCompare(b.hostName);
      });
    }

    const visibleZones = showSubnetZones
      ? snapshot.subnetZones.filter((z) => visiblePeerIds.has(z.routerPeerId))
      : [];

    // Collapse empty bands/columns cleanly
    const activeColumns: Array<{
      key: TailmeshPeer['zone'] | 'subnets';
      count: number;
    }> = [];
    for (const z of ['admin', 'cloud-edge', 'homeserver'] as const) {
      if (cols[z].length > 0) activeColumns.push({ key: z, count: cols[z].length });
    }
    if (visibleZones.length > 0) {
      activeColumns.push({ key: 'subnets', count: visibleZones.length });
    }

    const colIndexByKey = new Map<string, number>();
    activeColumns.forEach((c, idx) => {
      colIndexByKey.set(c.key, idx);
    });

    const rfNodes: Array<
      Node<PeerNodeData> | Node<SubnetNodeData> | Node<ZoneHeaderData> | Node<Record<string, unknown>>
    > = [];
    const nodePosById = new Map<string, { colIdx: number; rowIdx: number; vIdx: number; y: number }>();
    const visibleZoneIds = new Set<string>();
    let nextVIdx = 0;

    if (verticalLayout) {
      let cursorY = 16;
      const V_NODE_STEP = 138;
      const V_BAND_GAP = 54;

      for (const z of ['admin', 'cloud-edge', 'homeserver'] as const) {
        const list = cols[z];
        if (list.length === 0) continue;
        const colIdx = colIndexByKey.get(z)!;
        const onlineCnt = list.filter((p) => p.online).length;

        rfNodes.push({
          id: `header-${z}`,
          type: 'tailmeshZoneHeader',
          position: { x: 24, y: cursorY },
          draggable: false,
          selectable: false,
          data: {
            title: ZONE_META[z].title,
            countLabel: `${onlineCnt}/${list.length} online`,
            toneClass: ZONE_META[z].toneClass,
          },
        });
        cursorY += 36;

        list.forEach((peer, idx) => {
          const y = cursorY + idx * V_NODE_STEP;
          nodePosById.set(peer.id, { colIdx, rowIdx: idx, vIdx: nextVIdx++, y });
          rfNodes.push({
            id: peer.id,
            type: 'tailmeshPeer',
            position: { x: 24, y },
            data: {
              peer,
              isOrigin: peer.id === originId,
              isSelected: selectedPeerId === peer.id,
              onSelect: onSelectPeer,
            },
          });
        });

        cursorY += list.length * V_NODE_STEP + V_BAND_GAP;
      }

      if (visibleZones.length > 0) {
        const colIdx = colIndexByKey.get('subnets')!;
        rfNodes.push({
          id: 'header-subnets',
          type: 'tailmeshZoneHeader',
          position: { x: 24, y: cursorY },
          draggable: false,
          selectable: false,
          data: {
            title: 'LAN Subnets',
            countLabel: `${visibleZones.length} CIDR`,
            toneClass: 'text-[#d8b56b]',
          },
        });
        cursorY += 36;

        visibleZones.forEach((zone, idx) => {
          visibleZoneIds.add(zone.id);
          const y = cursorY + idx * V_NODE_STEP;
          nodePosById.set(zone.id, { colIdx, rowIdx: idx, vIdx: nextVIdx++, y });
          rfNodes.push({
            id: zone.id,
            type: 'tailmeshSubnet',
            position: { x: 34, y },
            data: { zone },
          });
        });
      }
    } else {
      const colXByKey = new Map<string, number>();
      activeColumns.forEach((c, idx) => {
        colXByKey.set(c.key, 24 + idx * COL_STEP);
      });

      const ROW_GAP = 140;
      const maxColCount = Math.max(1, ...activeColumns.map((c) => c.count));
      const totalHeight = maxColCount * ROW_GAP;

      for (const z of ['admin', 'cloud-edge', 'homeserver'] as const) {
        const list = cols[z];
        if (list.length === 0) continue;
        const x = colXByKey.get(z)!;
        const colIdx = colIndexByKey.get(z)!;
        const onlineCnt = list.filter((p) => p.online).length;

        rfNodes.push({
          id: `header-${z}`,
          type: 'tailmeshZoneHeader',
          position: { x, y: -36 },
          draggable: false,
          selectable: false,
          data: {
            title: ZONE_META[z].title,
            countLabel: `${onlineCnt}/${list.length} online`,
            toneClass: ZONE_META[z].toneClass,
          },
        });

        const colHeight = list.length * ROW_GAP;
        const startY = Math.max(8, (totalHeight - colHeight) / 2);
        list.forEach((peer, idx) => {
          const y = startY + idx * ROW_GAP;
          nodePosById.set(peer.id, { colIdx, rowIdx: idx, vIdx: nextVIdx++, y });
          rfNodes.push({
            id: peer.id,
            type: 'tailmeshPeer',
            position: { x, y },
            data: {
              peer,
              isOrigin: peer.id === originId,
              isSelected: selectedPeerId === peer.id,
              onSelect: onSelectPeer,
            },
          });
        });
      }

      if (visibleZones.length > 0) {
        const x = colXByKey.get('subnets')!;
        const colIdx = colIndexByKey.get('subnets')!;
        rfNodes.push({
          id: 'header-subnets',
          type: 'tailmeshZoneHeader',
          position: { x, y: -36 },
          draggable: false,
          selectable: false,
          data: {
            title: 'LAN Subnets',
            countLabel: `${visibleZones.length} CIDR`,
            toneClass: 'text-[#d8b56b]',
          },
        });

        const zHeight = visibleZones.length * ROW_GAP;
        const startY = Math.max(8, (totalHeight - zHeight) / 2);
        visibleZones.forEach((zone, idx) => {
          visibleZoneIds.add(zone.id);
          const y = startY + idx * ROW_GAP;
          nodePosById.set(zone.id, { colIdx, rowIdx: idx, vIdx: nextVIdx++, y });
          rfNodes.push({
            id: zone.id,
            type: 'tailmeshSubnet',
            position: { x, y },
            data: { zone },
          });
        });
      }
    }

    const candidateEdges = snapshot.edges.filter((e) => {
      if (e.kind === 'isolation-blocked' && !showBlockedBoundaries) return false;
      if (e.kind === 'subnet' && !showSubnetZones) return false;
      const srcOk = visiblePeerIds.has(e.sourcePeerId);
      const dstOk = visiblePeerIds.has(e.targetPeerId) || visibleZoneIds.has(e.targetPeerId);
      return srcOk && dstOk;
    });

    // Separate directional groups cleanly per source node
    const forwardGroups = new Map<string, TailmeshEdge[]>();
    const leftwardGroups = new Map<string, TailmeshEdge[]>();
    const pairGroups = new Map<string, TailmeshEdge[]>();
    for (const e of candidateEdges) {
      const sPos = nodePosById.get(e.sourcePeerId) ?? { colIdx: 0, rowIdx: 0, vIdx: 0, y: 0 };
      const dPos = nodePosById.get(e.targetPeerId) ?? { colIdx: 1, rowIdx: 0, vIdx: 1, y: 0 };
      const delta = dPos.colIdx - sPos.colIdx;
      if (delta === -1) {
        const lg = leftwardGroups.get(e.sourcePeerId) || [];
        lg.push(e);
        leftwardGroups.set(e.sourcePeerId, lg);
      } else if (delta === 1) {
        const fg = forwardGroups.get(e.sourcePeerId) || [];
        fg.push(e);
        forwardGroups.set(e.sourcePeerId, fg);
      }

      const pk = `${e.sourcePeerId}->${e.targetPeerId}`;
      const pg = pairGroups.get(pk) || [];
      pg.push(e);
      pairGroups.set(pk, pg);
    }

    for (const fg of forwardGroups.values()) {
      fg.sort((a, b) => (nodePosById.get(a.targetPeerId)?.y ?? 0) - (nodePosById.get(b.targetPeerId)?.y ?? 0));
    }
    for (const lg of leftwardGroups.values()) {
      lg.sort((a, b) => (nodePosById.get(a.targetPeerId)?.y ?? 0) - (nodePosById.get(b.targetPeerId)?.y ?? 0));
    }

    // Sort gutter/arch edges by span ascending so shorter paths nest inside longer arcs cleanly
    const orderedEdges = [...candidateEdges].sort((a, b) => {
      const aSrc = nodePosById.get(a.sourcePeerId);
      const aDst = nodePosById.get(a.targetPeerId);
      const bSrc = nodePosById.get(b.sourcePeerId);
      const bDst = nodePosById.get(b.targetPeerId);
      const aSpan = verticalLayout
        ? Math.abs((aDst?.vIdx ?? 0) - (aSrc?.vIdx ?? 0))
        : Math.abs((aDst?.colIdx ?? 0) - (aSrc?.colIdx ?? 0)) * 1000 + Math.abs((aDst?.y ?? 0) - (aSrc?.y ?? 0));
      const bSpan = verticalLayout
        ? Math.abs((bDst?.vIdx ?? 0) - (bSrc?.vIdx ?? 0))
        : Math.abs((bDst?.colIdx ?? 0) - (bSrc?.colIdx ?? 0)) * 1000 + Math.abs((bDst?.y ?? 0) - (bSrc?.y ?? 0));
      return aSpan - bSpan;
    });

    let topArchCounter = 0;
    let bottomArchCounter = 0;
    let sameColCounter = 0;
    let rightGutterCounter = 0;
    const FORWARD_T_SLOTS = [0.42, 0.58, 0.34, 0.66];
    const GUTTER_T_SLOTS = [0.36, 0.64, 0.5, 0.28, 0.72];

    const rfEdges: Edge<MeshEdgeData>[] = orderedEdges.map((e) => {
      const srcPos = nodePosById.get(e.sourcePeerId) ?? { colIdx: 0, rowIdx: 0, vIdx: 0, y: 0 };
      const dstPos = nodePosById.get(e.targetPeerId) ?? { colIdx: 1, rowIdx: 0, vIdx: 1, y: 0 };
      const colDelta = dstPos.colIdx - srcPos.colIdx;

      const fwdList = forwardGroups.get(e.sourcePeerId) || [];
      const fwdIdx = Math.max(0, fwdList.indexOf(e));
      const leftList = leftwardGroups.get(e.sourcePeerId) || [];
      const leftIdx = Math.max(0, leftList.indexOf(e));
      const pairList = pairGroups.get(`${e.sourcePeerId}->${e.targetPeerId}`) || [e];
      const pairIdx = pairList.indexOf(e);

      let sourceHandle: string;
      let targetHandle = 'left';
      let routeMode: MeshEdgeData['routeMode'] = 'forward';
      let laneOffset = 0;
      let labelT = 0.5;
      let labelOffsetY = 0;

      if (verticalLayout) {
        if (dstPos.vIdx === srcPos.vIdx + 1) {
          // Immediately adjacent card below with zero cards in between
          routeMode = 'forward';
          sourceHandle = 'bottom';
          targetHandle = 'top-tgt';
          if (pairList.length > 1) {
            laneOffset = pairIdx === 0 ? -24 : 26;
            labelT = pairIdx === 0 ? 0.36 : 0.66;
          }
        } else if (dstPos.vIdx < srcPos.vIdx || colDelta === 1) {
          // Upward edges or adjacent-band downward skips route cleanly along right gutter lanes
          routeMode = 'side-gutter-right';
          sourceHandle = 'right';
          targetHandle = 'right-tgt';
          laneOffset = 10 + rightGutterCounter * 24;
          labelT = GUTTER_T_SLOTS[rightGutterCounter % GUTTER_T_SLOTS.length];
          rightGutterCounter += 1;
        } else {
          // Longer downward skips (same-band or colDelta >= 2) route along left gutter lanes
          routeMode = 'same-col-left';
          sourceHandle = 'left-src';
          targetHandle = 'left';
          laneOffset = 10 + sameColCounter * 24;
          labelT = GUTTER_T_SLOTS[sameColCounter % GUTTER_T_SLOTS.length];
          sameColCounter += 1;
        }
      } else if (colDelta >= 2) {
        // Multi-column forward jump cleanly arches OVER middle columns
        routeMode = 'top-arch';
        sourceHandle = 'top';
        targetHandle = 'top-tgt';
        laneOffset = topArchCounter * 44;
        labelT = GUTTER_T_SLOTS[topArchCounter % GUTTER_T_SLOTS.length];
        topArchCounter += 1;
        labelOffsetY = -2;
      } else if (colDelta <= -2) {
        // Multi-column reverse jump cleanly arches UNDER middle columns
        routeMode = 'bottom-arch';
        sourceHandle = 'bottom';
        targetHandle = 'bottom-tgt';
        laneOffset = bottomArchCounter * 36;
        labelT = GUTTER_T_SLOTS[bottomArchCounter % GUTTER_T_SLOTS.length];
        bottomArchCounter += 1;
        labelOffsetY = 2;
      } else if (colDelta === -1) {
        // Adjacent leftward column connects cleanly left<-right across inter-column gap
        routeMode = 'forward';
        const leftSlots = leftList.length >= 3 ? ['left-src-top', 'left-src', 'left-src-bottom'] : ['left-src-top', 'left-src-bottom'];
        sourceHandle = leftList.length <= 1 ? 'left-src' : leftSlots[Math.min(leftSlots.length - 1, Math.floor((leftIdx / Math.max(1, leftList.length - 1)) * (leftSlots.length - 1)))];
        targetHandle = dstPos.y < srcPos.y - 35 ? 'right-tgt-bottom' : dstPos.y > srcPos.y + 35 ? 'right-tgt-top' : 'right-tgt';
        labelT = leftList.length <= 1 ? 0.5 : FORWARD_T_SLOTS[leftIdx % FORWARD_T_SLOTS.length];

        if (pairList.length > 1) {
          if (pairIdx === 0) {
            sourceHandle = 'left-src-top';
            targetHandle = 'right-tgt-top';
            laneOffset = -26;
            labelT = 0.38;
            labelOffsetY = -8;
          } else {
            sourceHandle = 'left-src-bottom';
            targetHandle = 'right-tgt-bottom';
            laneOffset = 28;
            labelT = 0.64;
            labelOffsetY = 10;
          }
        }
      } else if (colDelta === 0) {
        // Directly stacked vertical neighbor connects down cleanly; non-adjacent uses clear side gutter
        if (dstPos.rowIdx === srcPos.rowIdx + 1) {
          routeMode = 'forward';
          sourceHandle = 'bottom';
          targetHandle = 'top-tgt';
        } else {
          const useRightGutter = leftList.length > 0 && fwdList.length === 0;
          routeMode = useRightGutter ? 'same-col-right' : 'same-col-left';
          sourceHandle = useRightGutter ? 'right' : 'left-src';
          targetHandle = useRightGutter ? 'right-tgt' : 'left';
          laneOffset = sameColCounter * 34;
          labelT = GUTTER_T_SLOTS[sameColCounter % GUTTER_T_SLOTS.length];
          sameColCounter += 1;
        }
      } else {
        // Adjacent forward column (colDelta === 1)
        const rightSlots = fwdList.length >= 3 ? ['right-top', 'right', 'right-bottom'] : ['right-top', 'right-bottom'];
        sourceHandle = fwdList.length <= 1 ? 'right' : rightSlots[Math.min(rightSlots.length - 1, Math.floor((fwdIdx / Math.max(1, fwdList.length - 1)) * (rightSlots.length - 1)))];
        labelT = fwdList.length <= 1 ? 0.5 : FORWARD_T_SLOTS[fwdIdx % FORWARD_T_SLOTS.length];

        if (pairList.length > 1) {
          if (pairIdx === 0) {
            sourceHandle = 'right-top';
            targetHandle = 'left-top';
            laneOffset = -26;
            labelT = 0.38;
            labelOffsetY = -8;
          } else {
            sourceHandle = 'right-bottom';
            targetHandle = 'left-bottom';
            laneOffset = 28;
            labelT = 0.64;
            labelOffsetY = 10;
          }
        } else if (dstPos.y < srcPos.y - 35) {
          targetHandle = 'left-bottom';
        } else if (dstPos.y > srcPos.y + 35) {
          targetHandle = 'left-top';
        }
      }

      return {
        id: e.id,
        source: e.sourcePeerId,
        target: e.targetPeerId,
        sourceHandle,
        targetHandle,
        type: 'tailmeshEdge',
        data: {
          meshEdge: e,
          showAclPorts,
          isSelected: selectedEdgeId === e.id,
          routeMode,
          laneOffset,
          labelT,
          labelOffsetY,
          onSelect: onSelectEdge,
        },
      };
    });

    // Measure the drawing, including arcs and gutter lanes that leave the node grid.
    const bounds: GraphBounds = emptyBounds();
    const rectById = new Map<string, { x: number; y: number; w: number; h: number }>();
    for (const n of rfNodes) {
      const w = n.type === 'tailmeshSubnet' ? SUBNET_W : PEER_W;
      const h =
        n.type === 'tailmeshSubnet' ? SUBNET_H : n.type === 'tailmeshZoneHeader' ? HEADER_H : PEER_H;
      rectById.set(n.id, { x: n.position.x, y: n.position.y, w, h });
      includeRect(bounds, n.position.x, n.position.y, w, h);
    }
    for (const e of rfEdges) {
      const src = rectById.get(e.source);
      const dst = rectById.get(e.target);
      const d = e.data;
      if (!src || !dst || !d) continue;
      const lane = d.laneOffset;
      const me = d.meshEdge;
      const labelShown =
        Boolean(me.label) && (me.kind === 'isolation-blocked' || me.kind === 'subnet' || d.showAclPorts);
      const labelHalfW = labelShown ? edgeLabelHalfWidth(me.label ?? '', Boolean(me.conditional)) : 6;
      if (d.routeMode === 'top-arch') {
        const endY = Math.min(src.y, dst.y);
        includeRect(bounds, src.x, bezierPeak(endY, Math.min(-72, endY - 86) - lane) - LABEL_HALF_H);
      } else if (d.routeMode === 'bottom-arch') {
        const endY = Math.max(src.y + src.h, dst.y + dst.h);
        includeRect(bounds, src.x, bezierPeak(endY, endY + 96 + lane) + LABEL_HALF_H);
      } else if (d.routeMode === 'same-col-left') {
        const endX = Math.min(src.x, dst.x);
        includeRect(bounds, bezierPeak(endX, endX - 56 - lane) - labelHalfW, src.y);
      } else if (d.routeMode === 'same-col-right' || d.routeMode === 'side-gutter-right') {
        const endX = Math.max(src.x + src.w, dst.x + dst.w);
        includeRect(bounds, bezierPeak(endX, endX + 56 + lane) + labelHalfW, src.y);
      }
    }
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
          draggable: false,
          selectable: false,
          focusable: false,
          data: {},
        });
      }
    }

    return { nodes: rfNodes, edges: rfEdges, bounds };
  }, [
    peers,
    snapshot.self?.id,
    snapshot.subnetZones,
    snapshot.edges,
    showSubnetZones,
    showAclPorts,
    showBlockedBoundaries,
    selectedPeerId,
    selectedEdgeId,
    onSelectPeer,
    onSelectEdge,
    verticalLayout,
  ]);

  const nodeIdsSig = nodes.map((n) => n.id).join(',');
  const boundsSig = `${Math.round(bounds.maxX - bounds.minX)}x${Math.round(bounds.maxY - bounds.minY)}`;
  const layoutKey = `${verticalLayout ? 'v' : 'h'}-${isFullscreen ? 'fs' : 'inline'}-${boundsSig}-${nodeIdsSig}`;
  const fitPadding = verticalLayout ? 0.04 : 0.06;
  // On phones the inline graph is a tall, static diagram so the page scrolls
  // normally; fullscreen keeps pan and zoom.
  const staticCanvas = verticalLayout && !isFullscreen;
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
        </div>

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

      {/* Interactive Canvas: sized to the drawing's aspect ratio so it opens readable, without dead space */}
      <div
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
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          nodesConnectable={false}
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
          <AutoFitOnLayoutChange layoutKey={layoutKey} padding={fitPadding} />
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
