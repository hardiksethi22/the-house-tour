import React, { useEffect, useMemo, useState } from 'react';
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
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { ArrowRight, ExternalLink, GitBranch, LayoutGrid, List, RotateCcw, ScrollText, Sparkles, Terminal, Waves, X } from 'lucide-react';
import type {
  AccentTone,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  FlowGroupConfig,
  FlowNodeConfig,
  HostTelemetry,
  SanitizedServerConfig,
  ServiceHealthState,
} from '../../../shared/types';
import { ACCENT_STYLES, AppIcon, BrandMark } from './AppIcon';
import { DetailSideCard } from './DetailSideCard';
import { useSpringGraph } from '../hooks/useSpringGraph';
import { formatMemoryMb } from '../utils/format';
import { formatPercent } from '../utils/hostMetrics';
import { usePrivacy } from '../utils/privacy';

interface FlowNodeData extends Record<string, unknown> {
  nodeCfg: FlowNodeConfig;
  healthState: ServiceHealthState;
  statusHint?: string;
  container?: ContainerInfo;
  insight?: AppInsight;
  isSelected: boolean;
  onSelect: (node: FlowNodeConfig) => void;
}

interface DottedEdgeData extends Record<string, unknown> {
  label?: string;
  labelOffsetX?: number;
  labelOffsetY?: number;
  stepPosition?: number;
  stepOffset?: number;
  accent?: AccentTone;
  animated?: boolean;
  /** Highlighted brightly when either endpoint is actively dragged; softly dimmed otherwise. */
  dragEmphasis?: 'active' | 'dim';
}

function getFlowNodeState(
  node: FlowNodeConfig,
  containerByKey: Map<string, ContainerInfo>,
  appHealth: Record<string, AppHealthStatus>,
  hosts: Record<string, HostTelemetry>,
): { state: ServiceHealthState; hint?: string } {
  const cName = node.boundContainerId || node.containerName;
  const container =
    node.serverId && cName ? containerByKey.get(`${node.serverId}:${cName}`) : undefined;
  const health = node.appId ? appHealth[node.appId] : undefined;
  const hostOnline = node.serverId ? hosts[node.serverId]?.online : undefined;

  if (hostOnline === false) return { state: 'offline', hint: 'Host offline' };
  if (health?.state) return { state: health.state, hint: health.reason };
  if (health?.reachable === false) return { state: 'unreachable', hint: health.reason };
  if (container !== undefined) {
    return container.state === 'running'
      ? { state: 'healthy', hint: container.status }
      : { state: 'unreachable', hint: container.status };
  }
  if (health?.reachable === true) return { state: 'healthy', hint: health.reason };
  return { state: 'healthy' };
}

function buildContainerMap(containers: ContainerInfo[]): Map<string, ContainerInfo> {
  const map = new Map<string, ContainerInfo>();
  containers.forEach((c) => map.set(`${c.serverId}:${c.name}`, c));
  return map;
}

const FlowGlassNode: React.FC<NodeProps<Node<FlowNodeData>>> = ({ data, dragging }) => {
  const { nodeCfg, healthState, statusHint, container, insight, isSelected, onSelect } = data;
  const accent = ACCENT_STYLES[nodeCfg.accent || 'sky'];
  const dotClass =
    healthState === 'healthy' || healthState === 'basic'
      ? 'bg-emerald-400'
      : healthState === 'degraded'
        ? 'bg-amber-400 animate-pulse'
        : healthState === 'offline'
          ? 'bg-zinc-500'
          : 'bg-rose-400';

  return (
    <div
      onClick={() => onSelect(nodeCfg)}
      title={statusHint ? `${nodeCfg.label} · ${statusHint}` : nodeCfg.label}
      className={`flow-glass-node liquid-glass group relative w-[218px] select-none rounded-[20px] px-3.5 py-3 transition-[border-color] duration-150 ease-[var(--ease-out)] ${
        dragging
          ? 'cursor-grabbing'
          : 'cursor-grab [@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--surface-border-strong)]'
      } ${
        isSelected ? 'is-selected ring-1 ring-[#7c9fe0]/70 border-[var(--surface-border-strong)]' : ''
      }`}
    >
      <Handle id="left" type="target" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="left" type="source" position={Position.Left} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="left-top" type="target" position={Position.Left} style={{ top: '26%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="left-bottom" type="target" position={Position.Left} style={{ top: '74%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right" type="source" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right" type="target" position={Position.Right} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right-top" type="source" position={Position.Right} style={{ top: '26%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="right-bottom" type="source" position={Position.Right} style={{ top: '74%' }} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="top" type="target" position={Position.Top} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="top" type="source" position={Position.Top} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="bottom" type="source" position={Position.Bottom} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />
      <Handle id="bottom" type="target" position={Position.Bottom} className="!h-1.5 !w-1.5 !border-0 !bg-transparent !opacity-0 !pointer-events-none" />

      <div className="flex items-center gap-3">
        {nodeCfg.appId ? (
          <BrandMark
            name={nodeCfg.icon}
            appId={nodeCfg.appId}
            containerName={nodeCfg.kind === 'app' ? nodeCfg.containerName : undefined}
            featured={isSelected}
            className="h-10 w-10"
          />
        ) : (
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border ${accent.badge}`}>
            <AppIcon name={nodeCfg.icon} className="h-[18px] w-[18px]" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-[12.5px] font-semibold tracking-tight ink-1">{nodeCfg.label}</span>
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span
                className={`relative inline-flex h-2.5 w-2.5 rounded-full ${dotClass} ${
                  healthState === 'healthy' || healthState === 'basic'
                    ? 'ring-2 ring-emerald-400/25'
                    : 'ring-2 ring-black/20'
                }`}
              />
            </span>
          </div>
          {nodeCfg.sublabel && (
            <p className="mt-0.5 line-clamp-1 text-[10.5px] leading-tight ink-3">{nodeCfg.sublabel}</p>
          )}
        </div>
      </div>

      {(insight?.metrics?.[0] || container) && (
        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl bg-white/[0.035] border border-white/[0.06] px-2.5 py-1.5 font-mono text-[10px]">
          {insight?.metrics?.[0] ? (
            <>
              <span className="ink-3 truncate">{insight.metrics[0].label}</span>
              <span className="truncate max-w-[125px] font-semibold ink-1 tabular-nums">{insight.metrics[0].value}</span>
            </>
          ) : (
            <>
              <span className="ink-2">{container?.cpuPercent !== null && container?.cpuPercent !== undefined ? `${formatPercent(container.cpuPercent)} CPU` : container?.state}</span>
              <span className="ink-3">{container?.memoryUsedMb !== null ? formatMemoryMb(container?.memoryUsedMb) : nodeCfg.serverId}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
};

const DottedFlowEdge: React.FC<EdgeProps<Edge<DottedEdgeData>>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}) => {
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const flipped =
    (sourcePosition === Position.Right && dx < -36) ||
    (sourcePosition === Position.Left && dx > 36);
  const useVertical = Math.abs(dy) > Math.abs(dx) * 1.35 && Math.abs(dy) > 90;
  const effectiveSourcePos = useVertical
    ? dy >= 0
      ? Position.Bottom
      : Position.Top
    : flipped
      ? sourcePosition === Position.Right
        ? Position.Left
        : Position.Right
      : sourcePosition;
  const effectiveTargetPos = useVertical
    ? dy >= 0
      ? Position.Top
      : Position.Bottom
    : flipped
      ? targetPosition === Position.Left
        ? Position.Right
        : Position.Left
      : targetPosition;

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition: effectiveSourcePos,
    targetX,
    targetY,
    targetPosition: effectiveTargetPos,
    curvature: 0.34,
  });

  const accentTone = data?.accent || 'sky';
  const accent = ACCENT_STYLES[accentTone];
  const markerId = `flow-arrow-${accentTone}`;
  const finalLabelX = labelX + (data?.labelOffsetX || 0);
  const finalLabelY = labelY + (data?.labelOffsetY || 0);
  const dragOpacity = data?.dragEmphasis === 'dim' ? 0.22 : 1;
  const strokeW = data?.dragEmphasis === 'active' ? 2.8 : 2;

  return (
    <>
      <BaseEdge
        id={`${id}-glow`}
        path={edgePath}
        style={{
          stroke: accent.glow,
          strokeWidth: data?.dragEmphasis === 'active' ? 6.5 : 4.5,
          strokeDasharray: '2 10',
          strokeLinecap: 'round',
          opacity: dragOpacity,
          transition: 'opacity 140ms var(--ease-out)',
        }}
      />
      <path
        id={id}
        d={edgePath}
        fill="none"
        markerEnd={`url(#${markerId})`}
        className={data?.animated !== false ? 'animate-dash-flow' : undefined}
        style={{
          stroke: accent.stroke,
          strokeWidth: strokeW,
          strokeDasharray: '4 7',
          strokeLinecap: 'round',
          opacity: dragOpacity,
          transition: 'opacity 140ms var(--ease-out)',
        }}
      />
      {data?.label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${finalLabelX}px,${finalLabelY}px)`,
              pointerEvents: 'none',
              opacity: dragOpacity,
              transition: 'opacity 140ms var(--ease-out)',
            }}
            className="edge-label-pill whitespace-nowrap rounded-full px-2.5 py-0.5 text-[10px] font-medium shadow-sm"
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

const nodeTypes = { flowGlass: FlowGlassNode };
const edgeTypes = { dottedFlow: DottedFlowEdge };

/**
 * Registers React Flow's imperative `setNodes` updater so damped spring
 * physics animate node transforms at 60–120fps without re-rendering React.
 */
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

interface FlowTopologyProps {
  flows: FlowGroupConfig[];
  selectedFlowId?: string;
  onSelectFlow?: (flowId: string) => void;
  containers: ContainerInfo[];
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  hosts: Record<string, HostTelemetry>;
  servers: SanitizedServerConfig[];
  readOnly?: boolean;
  dozzleUrl?: string;
  heightClass?: string;
  onOpenLogs: (serverId: string, containerName: string) => void;
  onOpenTerminal: (server: SanitizedServerConfig) => void;
  onOpenGoblinEasterEgg?: () => void;
}

export const FlowTopology: React.FC<FlowTopologyProps> = ({
  flows,
  selectedFlowId,
  onSelectFlow,
  containers,
  appHealth,
  appInsights,
  hosts,
  servers,
  readOnly = false,
  dozzleUrl,
  heightClass = 'h-[350px] sm:h-[440px] lg:h-[calc(100vh-235px)] lg:min-h-[420px]',
  onOpenLogs,
  onOpenTerminal,
  onOpenGoblinEasterEgg,
}) => {
  const privacy = usePrivacy();
  const [internalFlowId, setInternalFlowId] = useState<string>(flows[0]?.id || '');
  const [selectedNode, setSelectedNode] = useState<FlowNodeConfig | null>(null);
  const [viewMode, setViewMode] = useState<'auto' | 'graph' | 'pipeline'>('auto');
  const [springEnabled, setSpringEnabled] = useState(true);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  const [isCompactInspector, setIsCompactInspector] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mqMobile = window.matchMedia('(max-width: 639px)');
    const mqCompact = window.matchMedia('(max-width: 1023px)');
    const onChange = () => {
      setIsMobileViewport(mqMobile.matches);
      setIsCompactInspector(mqCompact.matches);
    };
    onChange();
    mqMobile.addEventListener('change', onChange);
    mqCompact.addEventListener('change', onChange);
    return () => {
      mqMobile.removeEventListener('change', onChange);
      mqCompact.removeEventListener('change', onChange);
    };
  }, []);

  const isPipelineView = viewMode === 'pipeline' || (viewMode === 'auto' && isMobileViewport);

  const effectiveFlowId = selectedFlowId ?? internalFlowId;
  const activeFlow = flows.find((f) => f.id === effectiveFlowId) || flows[0];

  const selectFlow = (id: string) => {
    setSelectedNode(null);
    if (onSelectFlow) onSelectFlow(id);
    else setInternalFlowId(id);
  };

  const containerByKey = useMemo(() => buildContainerMap(containers), [containers]);

  const basePositions = useMemo(() => {
    const out: Record<string, { x: number; y: number }> = {};
    for (const n of activeFlow?.nodes ?? []) out[n.id] = { x: n.x, y: n.y };
    return out;
  }, [activeFlow]);

  const imperativeSetterRef = React.useRef<
    ((positions: Record<string, { x: number; y: number }>) => void) | null
  >(null);
  const registerSetter = React.useCallback(
    (fn: ((positions: Record<string, { x: number; y: number }>) => void) | null) => {
      imperativeSetterRef.current = fn;
    },
    [],
  );
  const applyPositions = React.useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      imperativeSetterRef.current?.(positions);
    },
    [],
  );

  const spring = useSpringGraph({
    layoutKey: activeFlow?.id || 'none',
    persistKey: activeFlow ? `flow-${activeFlow.id}` : undefined,
    nodeSize: { w: 218, h: 98 },
    basePositions,
    edges: activeFlow?.edges ?? [],
    springEnabled,
    applyPositions,
  });

  const {
    applyOffset,
    draggingId,
    hasMoved,
    resetNode,
    resetLayout,
    wasJustDragged,
    handleNodeDragStart,
    handleNodeDrag,
    handleNodeDragStop,
  } = spring;

  const { nodes: derivedNodes, edges } = useMemo(() => {
    if (!activeFlow) return { nodes: [], edges: [] };

    const rfNodes: Node<FlowNodeData>[] = activeFlow.nodes.map((n) => {
      const cName = n.boundContainerId || n.containerName;
      const container =
        n.serverId && cName ? containerByKey.get(`${n.serverId}:${cName}`) : undefined;
      const insight = n.appId ? appInsights[n.appId] : undefined;
      const status = getFlowNodeState(n, containerByKey, appHealth, hosts);

      return {
        id: n.id,
        type: 'flowGlass',
        position: applyOffset(n.id, { x: n.x, y: n.y }),
        draggable: true,
        data: {
          nodeCfg: {
            ...n,
            label: privacy.redactText(n.label),
            sublabel: n.sublabel ? privacy.redactText(n.sublabel) : n.sublabel,
          },
          healthState: status.state,
          statusHint: status.hint,
          container,
          insight,
          isSelected: selectedNode?.id === n.id,
          onSelect: (node) => {
            if (wasJustDragged()) return;
            setSelectedNode((cur) => (cur?.id === node.id ? null : node));
          },
        },
      };
    });

    const rfEdges: Edge<DottedEdgeData>[] = activeFlow.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle || 'right',
      targetHandle: e.targetHandle || 'left',
      type: 'dottedFlow',
      data: {
        label: e.label ? privacy.redactText(e.label) : e.label,
        labelOffsetX: e.labelOffsetX,
        labelOffsetY: e.labelOffsetY,
        stepPosition: e.stepPosition,
        stepOffset: e.stepOffset,
        accent: e.accent,
        animated: e.animated ?? true,
        dragEmphasis: draggingId
          ? e.source === draggingId || e.target === draggingId
            ? 'active'
            : 'dim'
          : undefined,
      },
    }));

    return { nodes: rfNodes, edges: rfEdges };
  }, [activeFlow, containerByKey, appHealth, appInsights, hosts, selectedNode?.id, privacy, applyOffset, draggingId, wasJustDragged]);

  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node<FlowNodeData>>(derivedNodes);
  useEffect(() => {
    setRfNodes((cur) => {
      if (cur.length !== derivedNodes.length) return derivedNodes;
      const posById = new Map(cur.map((n) => [n.id, n.position]));
      return derivedNodes.map((n) => ({
        ...n,
        position: posById.get(n.id) ?? n.position,
      }));
    });
  }, [derivedNodes, setRfNodes]);
  const prevFlowIdRef = React.useRef(activeFlow?.id);
  useEffect(() => {
    if (prevFlowIdRef.current !== activeFlow?.id) {
      prevFlowIdRef.current = activeFlow?.id;
      setRfNodes(derivedNodes);
    }
  }, [activeFlow?.id, derivedNodes, setRfNodes]);

  if (!activeFlow) {
    return (
      <section className="liquid-glass rounded-3xl p-8 text-center">
        <GitBranch className="mx-auto mb-2.5 h-7 w-7 ink-3" />
        <h2 className="text-sm font-semibold ink-1">No Flows Configured</h2>
        <p className="mt-1 text-xs ink-2">
          Define <code className="font-mono ink-1">flows</code> entries in{' '}
          <code className="font-mono ink-1">config/config.yaml</code> to visualize service topologies.
        </p>
      </section>
    );
  }

  const selectedServer = selectedNode?.serverId
    ? servers.find((s) => s.id === selectedNode.serverId)
    : undefined;
  const selectedCName = selectedNode?.boundContainerId || selectedNode?.containerName;
  const selectedContainer =
    selectedNode?.serverId && selectedCName
      ? containerByKey.get(`${selectedNode.serverId}:${selectedCName}`)
      : undefined;
  const selectedInsight = selectedNode?.appId ? appInsights[selectedNode.appId] : undefined;

  const flowHealth = (() => {
    let healthy = 0;
    let attention = 0;
    for (const n of activeFlow.nodes) {
      const st = getFlowNodeState(n, containerByKey, appHealth, hosts).state;
      if (st === 'healthy' || st === 'basic') healthy += 1;
      else attention += 1;
    }
    return { healthy, attention, total: activeFlow.nodes.length };
  })();

  return (
    <section className="liquid-glass scroll-mt-16 rounded-3xl p-4 sm:p-5">
      <div className="flex flex-col gap-3.5 mb-4 pt-0.5">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="brand-tile h-11 w-11 shrink-0" style={{ ['--brand-tint' as string]: '#6b9bd2' }}>
              <GitBranch className="h-5 w-5 text-white" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-semibold tracking-tight ink-1">
                  Interactive Stack &amp; Data Flows
                </h2>
                <span className="surface-chip inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ink-2 tabular-nums">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                  {flowHealth.healthy}/{flowHealth.total} healthy
                </span>
                {flowHealth.attention > 0 && (
                  <span className="surface-chip inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium text-amber-300 tabular-nums">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                    {flowHealth.attention} attention
                  </span>
                )}
              </div>
              <p className="text-xs ink-2 line-clamp-2 mt-0.5">{privacy.redactText(activeFlow.description)}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between sm:justify-end gap-2 w-full lg:w-auto">
            <div className="surface-chip flex flex-nowrap sm:flex-wrap items-center gap-1 rounded-2xl p-1 max-w-full overflow-x-auto scrollbar-none" role="tablist" aria-label="Flows">
              {flows.map((flow) => {
                const active = flow.id === activeFlow.id;
                return (
                  <button
                    key={flow.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => selectFlow(flow.id)}
                    className={`rounded-xl px-2.5 sm:px-3 py-1.5 min-h-[32px] text-xs font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                      active ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                    }`}
                  >
                    {flow.label}
                  </button>
                );
              })}
            </div>

            <div className="surface-chip flex items-center gap-0.5 rounded-xl p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('graph')}
                title="Interactive Graph Canvas"
                aria-pressed={!isPipelineView}
                className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                  !isPipelineView ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1'
                }`}
              >
                <LayoutGrid className="w-3 h-3" />
                <span>Graph</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('pipeline')}
                title="Mobile-Friendly Pipeline List"
                aria-pressed={isPipelineView}
                className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                  isPipelineView ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1'
                }`}
              >
                <List className="w-3 h-3" />
                <span>Pipeline</span>
              </button>
            </div>

            {!isPipelineView && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  aria-pressed={springEnabled}
                  onClick={() => setSpringEnabled((v) => !v)}
                  title="Toggle springy connected node physics while dragging"
                  className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                    springEnabled ? 'liquid-pill ink-1' : 'surface-chip ink-3 hover:ink-1'
                  }`}
                >
                  <Waves className="w-3.5 h-3.5" />
                  <span>Spring</span>
                </button>
                {hasMoved && (
                  <button
                    type="button"
                    onClick={resetLayout}
                    title="Spring nodes back to default layout"
                    className="surface-chip inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-2.5 py-1 text-[11px] font-medium ink-2 hover:ink-1 cursor-pointer transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            )}

            {onOpenGoblinEasterEgg && (
              <button
                type="button"
                onClick={onOpenGoblinEasterEgg}
                title="Hardware Rack Blueprint"
                className="surface-chip rounded-xl inline-flex min-h-[34px] min-w-[34px] items-center justify-center ink-3 hover:ink-1 transition cursor-pointer"
                aria-label="Open Hardware Rack Blueprint"
              >
                <Sparkles className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Canvas / Pipeline + Non-Overlapping Side/Bottom Inspector */}
      <div className="flex flex-col lg:flex-row gap-3">
        {isPipelineView ? (
          <div className="flex-1 space-y-3">
            {/* Pipeline Node Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {activeFlow.nodes.map((node) => {
                const cName = node.boundContainerId || node.containerName;
                const container =
                  node.serverId && cName ? containerByKey.get(`${node.serverId}:${cName}`) : undefined;
                const insight = node.appId ? appInsights[node.appId] : undefined;
                const status = getFlowNodeState(node, containerByKey, appHealth, hosts);
                const accent = ACCENT_STYLES[node.accent || 'sky'];
                const dotClass =
                  status.state === 'healthy' || status.state === 'basic'
                    ? 'bg-emerald-400'
                    : status.state === 'degraded'
                      ? 'bg-amber-400 animate-pulse'
                      : status.state === 'offline'
                        ? 'bg-zinc-500'
                        : 'bg-rose-400';
                const outgoing = activeFlow.edges.filter((e) => e.source === node.id);

                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => setSelectedNode((cur) => (cur?.id === node.id ? null : node))}
                    className={`glass-tile card-interactive w-full rounded-2xl p-3.5 text-left cursor-pointer space-y-2.5 ${
                      selectedNode?.id === node.id
                        ? 'ring-1 ring-[#4f8ee8]/60'
                        : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        {node.appId ? (
                          <BrandMark
                            name={node.icon}
                            appId={node.appId}
                            containerName={node.kind === 'app' ? node.containerName : undefined}
                            featured={selectedNode?.id === node.id}
                            className="h-10 w-10"
                          />
                        ) : (
                          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] border ${accent.badge}`}>
                            <AppIcon name={node.icon} className="h-[18px] w-[18px]" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-semibold ink-1">
                              {privacy.redactText(node.label)}
                            </span>
                            <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
                          </div>
                          {node.sublabel && (
                            <p className="truncate text-[10.5px] ink-3">{privacy.redactText(node.sublabel)}</p>
                          )}
                        </div>
                      </div>
                      {node.serverId && (
                        <span className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[10px] ink-3 shrink-0">
                          {privacy.redactHostName(node.serverId, node.serverId)}
                        </span>
                      )}
                    </div>

                    {(insight?.metrics?.[0] || container) && (
                      <div className="flex items-center justify-between border-t border-white/10 pt-1.5 font-mono text-[10px] ink-2">
                        {insight?.metrics?.[0] ? (
                          <>
                            <span className="ink-3">{insight.metrics[0].label}</span>
                            <span className="font-semibold ink-1">{privacy.redactText(insight.metrics[0].value)}</span>
                          </>
                        ) : (
                          <>
                            <span>{container?.cpuPercent !== null && container?.cpuPercent !== undefined ? `${formatPercent(container.cpuPercent)} CPU` : container?.state}</span>
                            <span>{container?.memoryUsedMb !== null ? formatMemoryMb(container?.memoryUsedMb) : ''}</span>
                          </>
                        )}
                      </div>
                    )}

                    {outgoing.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {outgoing.map((e) => {
                          const targetNode = activeFlow.nodes.find((tn) => tn.id === e.target);
                          return (
                            <span
                              key={e.id}
                              className="surface-chip inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ink-2"
                            >
                              <ArrowRight className="w-2.5 h-2.5 ink-3" />
                              {targetNode ? privacy.redactText(targetNode.label) : e.target}
                              {e.label ? <span className="font-mono ink-3">({privacy.redactText(e.label)})</span> : null}
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className={`flow-canvas relative flex-1 ${heightClass} overflow-hidden rounded-2xl`}>
            {/* Directional SVG Arrowhead Markers per Accent */}
            <svg className="absolute h-0 w-0 pointer-events-none" aria-hidden="true">
              <defs>
                {(Object.keys(ACCENT_STYLES) as AccentTone[]).map((tone) => (
                  <marker
                    key={tone}
                    id={`flow-arrow-${tone}`}
                    viewBox="0 0 12 12"
                    refX="10"
                    refY="6"
                    markerWidth="7"
                    markerHeight="7"
                    orient="auto-start-reverse"
                  >
                    <path d="M 1 2 L 10 6 L 1 10 z" fill={ACCENT_STYLES[tone].stroke} />
                  </marker>
                ))}
              </defs>
            </svg>

            <ReactFlow
              key={activeFlow.id}
              nodes={rfNodes}
              edges={edges}
              onNodesChange={onNodesChange}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              nodesConnectable={false}
              nodesDraggable
              onNodeDragStart={handleNodeDragStart}
              onNodeDrag={handleNodeDrag}
              onNodeDragStop={handleNodeDragStop}
              onNodeDoubleClick={(_, node) => resetNode(node.id)}
              preventScrolling={false}
              fitView
              fitViewOptions={{ padding: 0.14 }}
              minZoom={0.3}
              maxZoom={1.5}
              proOptions={{ hideAttribution: true }}
            >
              <SpringPositionBridge register={registerSetter} />
              <Background color="rgba(255,255,255,0.06)" gap={24} size={1} />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>
        )}

        {selectedNode && !isCompactInspector && (
          <aside className="hidden lg:flex liquid-glass-subtle w-[270px] shrink-0 rounded-2xl p-4 flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold ink-1">
                    {privacy.redactText(selectedNode.label)}
                  </p>
                  <p className="truncate text-[11px] ink-2">
                    {selectedNode.serverId
                      ? `${privacy.redactHostName(selectedNode.serverId, selectedNode.serverId)} · `
                      : ''}
                    {selectedNode.sublabel ? privacy.redactText(selectedNode.sublabel) : selectedNode.kind}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedNode(null)}
                  className="rounded-lg p-1 ink-3 hover:ink-1 surface-chip cursor-pointer"
                  aria-label="Close node details"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {selectedInsight && (
                <div className="surface-chip rounded-xl p-2.5 text-[11px] ink-1">
                  {privacy.redactText(selectedInsight.summary)}
                </div>
              )}

              {selectedContainer && (
                <div className="surface-chip rounded-xl px-2.5 py-2 text-[11px] font-mono ink-1 space-y-1">
                  <div className="flex justify-between">
                    <span className="ink-3">Status</span>
                    <span>{selectedContainer.status}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="ink-3">CPU / RAM</span>
                    <span>
                      {selectedContainer.cpuPercent ?? '—'}% · {formatMemoryMb(selectedContainer.memoryUsedMb)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="mt-4 flex flex-wrap gap-1.5 pt-3 border-t border-[var(--surface-border)]">
              {selectedNode.url && (
                <a
                  {...privacy.linkProps(selectedNode.url)}
                  title={privacy.enabled ? privacy.redactUrl(selectedNode.url) : selectedNode.url}
                  className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium"
                >
                  Open App <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {selectedNode.serverId && selectedCName && (
                <button
                  type="button"
                  onClick={() => onOpenLogs(selectedNode.serverId!, selectedCName)}
                  className="surface-chip inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium ink-1 cursor-pointer"
                >
                  <ScrollText className="w-3 h-3" /> Logs
                </button>
              )}
              {dozzleUrl && selectedCName && (
                <a
                  {...privacy.linkProps(dozzleUrl)}
                  title={privacy.enabled ? privacy.redactUrl(dozzleUrl) : dozzleUrl}
                  className="surface-chip inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] ink-2 hover:ink-1"
                >
                  Dozzle <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {selectedServer?.sshEnabled && !readOnly && (
                <button
                  type="button"
                  onClick={() => onOpenTerminal(selectedServer)}
                  className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium cursor-pointer"
                >
                  <Terminal className="w-3 h-3" /> SSH
                </button>
              )}
            </div>
          </aside>
        )}
      </div>

      <DetailSideCard
        open={Boolean(selectedNode && isCompactInspector)}
        title={selectedNode ? privacy.redactText(selectedNode.label) : ''}
        subtitle={
          selectedNode
            ? `${
                selectedNode.serverId
                  ? `${privacy.redactHostName(selectedNode.serverId, selectedNode.serverId)} · `
                  : ''
              }${selectedNode.sublabel ? privacy.redactText(selectedNode.sublabel) : selectedNode.kind}`
            : undefined
        }
        onClose={() => setSelectedNode(null)}
        footer={
          selectedNode && (
            <div className="flex flex-wrap gap-2">
              {selectedNode.url && (
                <a
                  {...privacy.linkProps(selectedNode.url)}
                  title={privacy.enabled ? privacy.redactUrl(selectedNode.url) : selectedNode.url}
                  className="liquid-pill inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium"
                >
                  Open App <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {selectedNode.serverId && selectedCName && (
                <button
                  type="button"
                  onClick={() => onOpenLogs(selectedNode.serverId!, selectedCName)}
                  className="surface-chip inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium ink-1 cursor-pointer"
                >
                  <ScrollText className="w-3.5 h-3.5" /> Logs
                </button>
              )}
              {dozzleUrl && selectedCName && (
                <a
                  {...privacy.linkProps(dozzleUrl)}
                  title={privacy.enabled ? privacy.redactUrl(dozzleUrl) : dozzleUrl}
                  className="surface-chip inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs ink-2 hover:ink-1"
                >
                  Dozzle <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {selectedServer?.sshEnabled && !readOnly && (
                <button
                  type="button"
                  onClick={() => onOpenTerminal(selectedServer)}
                  className="liquid-pill inline-flex min-h-[36px] items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5" /> SSH
                </button>
              )}
            </div>
          )
        }
      >
        {selectedNode && (
          <div className="space-y-3">
            {selectedInsight && (
              <div className="surface-chip rounded-2xl p-3 text-xs leading-relaxed ink-1">
                {privacy.redactText(selectedInsight.summary)}
              </div>
            )}

            {selectedContainer && (
              <div className="surface-chip rounded-2xl px-3.5 py-2.5 text-xs font-mono ink-1 space-y-1.5">
                <div className="flex justify-between">
                  <span className="ink-3">Container</span>
                  <span className="truncate max-w-[180px]">{selectedCName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="ink-3">Status</span>
                  <span>{selectedContainer.status}</span>
                </div>
                <div className="flex justify-between">
                  <span className="ink-3">CPU / RAM</span>
                  <span>
                    {selectedContainer.cpuPercent ?? '—'}% · {formatMemoryMb(selectedContainer.memoryUsedMb)}
                  </span>
                </div>
              </div>
            )}
          </div>
        )}
      </DetailSideCard>
    </section>
  );
};
