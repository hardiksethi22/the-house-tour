import React, { useMemo, useState } from 'react';
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { ExternalLink, GitBranch, ScrollText, Sparkles, Terminal, X } from 'lucide-react';
import type {
  AccentTone,
  AppHealthStatus,
  AppInsight,
  ContainerInfo,
  FlowGroupConfig,
  FlowNodeConfig,
  HostTelemetry,
  SanitizedServerConfig,
} from '../../../shared/types';
import { ACCENT_STYLES, AppIcon } from './AppIcon';

interface FlowNodeData extends Record<string, unknown> {
  nodeCfg: FlowNodeConfig;
  isUp: boolean;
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
}

function isFlowNodeHealthy(
  node: FlowNodeConfig,
  containerByKey: Map<string, ContainerInfo>,
  appHealth: Record<string, AppHealthStatus>,
  hosts: Record<string, HostTelemetry>,
): boolean {
  const container =
    node.serverId && node.containerName ? containerByKey.get(`${node.serverId}:${node.containerName}`) : undefined;
  if (container !== undefined) return container.state === 'running';
  const health = node.appId ? appHealth[node.appId]?.reachable : undefined;
  if (health !== null && health !== undefined) return health;
  const hostOnline = node.serverId ? hosts[node.serverId]?.online : undefined;
  return hostOnline ?? true;
}

function buildContainerMap(containers: ContainerInfo[]): Map<string, ContainerInfo> {
  const map = new Map<string, ContainerInfo>();
  containers.forEach((c) => map.set(`${c.serverId}:${c.name}`, c));
  return map;
}

const FlowGlassNode: React.FC<NodeProps<Node<FlowNodeData>>> = ({ data }) => {
  const { nodeCfg, isUp, container, insight, isSelected, onSelect } = data;
  const accent = ACCENT_STYLES[nodeCfg.accent || 'sky'];

  return (
    <div
      onClick={() => onSelect(nodeCfg)}
      className={`liquid-glass group relative w-[212px] cursor-pointer rounded-2xl px-3.5 py-2.5 transition-transform duration-200 hover:border-white/25 ${
        isSelected ? 'ring-1 ring-white/50 border-white/40' : ''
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

      <div className="flex items-center gap-2.5">
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${accent.badge}`}>
          <AppIcon name={nodeCfg.icon} className="w-4 h-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1.5">
            <span className="truncate text-xs font-semibold ink-1">{nodeCfg.label}</span>
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                isUp ? 'bg-emerald-400' : 'bg-rose-400'
              }`}
            />
          </div>
          {nodeCfg.sublabel && (
            <p className="line-clamp-2 text-[10.5px] leading-tight ink-2">{nodeCfg.sublabel}</p>
          )}
        </div>
      </div>

      {(insight?.metrics?.[0] || container) && (
        <div className="mt-2 flex items-center justify-between border-t border-white/10 pt-1.5 font-mono text-[10px] ink-2">
          {insight?.metrics?.[0] ? (
            <>
              <span className="ink-3">{insight.metrics[0].label}</span>
              <span className="truncate max-w-[115px] font-semibold ink-1">{insight.metrics[0].value}</span>
            </>
          ) : (
            <>
              <span>{container?.cpuPercent !== null ? `${container?.cpuPercent}% CPU` : container?.state}</span>
              <span>{container?.memoryUsedMb !== null ? `${container?.memoryUsedMb} MiB` : nodeCfg.serverId}</span>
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
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 6,
    offset: data?.stepOffset ?? 22,
    stepPosition: data?.stepPosition ?? 0.5,
  });

  const accentTone = data?.accent || 'sky';
  const accent = ACCENT_STYLES[accentTone];
  const markerId = `flow-arrow-${accentTone}`;
  const finalLabelX = labelX + (data?.labelOffsetX || 0);
  const finalLabelY = labelY + (data?.labelOffsetY || 0);

  return (
    <>
      <BaseEdge
        id={`${id}-glow`}
        path={edgePath}
        style={{
          stroke: accent.glow,
          strokeWidth: 4.5,
          strokeDasharray: '2 10',
          strokeLinecap: 'round',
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
          strokeWidth: 2,
          strokeDasharray: '4 7',
          strokeLinecap: 'round',
        }}
      />
      {data?.label && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${finalLabelX}px,${finalLabelY}px)`,
              pointerEvents: 'none',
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

interface FlowTopologyProps {
  flows: FlowGroupConfig[];
  selectedFlowId?: string;
  onSelectFlow?: (flowId: string) => void;
  containers: ContainerInfo[];
  appHealth: Record<string, AppHealthStatus>;
  appInsights: Record<string, AppInsight>;
  hosts: Record<string, HostTelemetry>;
  servers: SanitizedServerConfig[];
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
  dozzleUrl,
  heightClass = 'h-[calc(100vh-195px)] min-h-[500px]',
  onOpenLogs,
  onOpenTerminal,
  onOpenGoblinEasterEgg,
}) => {
  const [internalFlowId, setInternalFlowId] = useState<string>(flows[0]?.id || '');
  const [selectedNode, setSelectedNode] = useState<FlowNodeConfig | null>(null);

  const effectiveFlowId = selectedFlowId ?? internalFlowId;
  const activeFlow = flows.find((f) => f.id === effectiveFlowId) || flows[0];

  const selectFlow = (id: string) => {
    setSelectedNode(null);
    if (onSelectFlow) onSelectFlow(id);
    else setInternalFlowId(id);
  };

  const containerByKey = useMemo(() => buildContainerMap(containers), [containers]);

  const { nodes, edges } = useMemo(() => {
    if (!activeFlow) return { nodes: [], edges: [] };

    const rfNodes: Node<FlowNodeData>[] = activeFlow.nodes.map((n) => {
      const container =
        n.serverId && n.containerName ? containerByKey.get(`${n.serverId}:${n.containerName}`) : undefined;
      const insight = n.appId ? appInsights[n.appId] : undefined;
      const isUp = isFlowNodeHealthy(n, containerByKey, appHealth, hosts);

      return {
        id: n.id,
        type: 'flowGlass',
        position: { x: n.x, y: n.y },
        data: {
          nodeCfg: n,
          isUp,
          container,
          insight,
          isSelected: selectedNode?.id === n.id,
          onSelect: (node) => setSelectedNode((cur) => (cur?.id === node.id ? null : node)),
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
        label: e.label,
        labelOffsetX: e.labelOffsetX,
        labelOffsetY: e.labelOffsetY,
        stepPosition: e.stepPosition,
        stepOffset: e.stepOffset,
        accent: e.accent,
        animated: e.animated ?? true,
      },
    }));

    return { nodes: rfNodes, edges: rfEdges };
  }, [activeFlow, containerByKey, appHealth, appInsights, hosts, selectedNode?.id]);

  if (!activeFlow) {
    return (
      <section className="liquid-glass rounded-3xl p-8 text-center">
        <GitBranch className="mx-auto mb-2.5 h-7 w-7 ink-3" />
        <h2 className="text-sm font-semibold ink-1">No Flows Configured</h2>
        <p className="mt-1 text-xs ink-2">
          Define <code className="font-mono ink-1">flows</code> entries in{' '}
          <code className="font-mono ink-1">config/homelab.yaml</code> to visualize service topologies.
        </p>
      </section>
    );
  }

  const selectedServer = selectedNode?.serverId
    ? servers.find((s) => s.id === selectedNode.serverId)
    : undefined;
  const selectedContainer =
    selectedNode?.serverId && selectedNode.containerName
      ? containerByKey.get(`${selectedNode.serverId}:${selectedNode.containerName}`)
      : undefined;
  const selectedInsight = selectedNode?.appId ? appInsights[selectedNode.appId] : undefined;

  return (
    <section className="liquid-glass rounded-3xl p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div>
          <h2 className="text-sm sm:text-base font-semibold tracking-tight ink-1">
            Interactive Stack & Data Flows
          </h2>
          <p className="text-xs ink-2">{activeFlow.description}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="surface-chip flex flex-wrap items-center gap-1 rounded-2xl p-1">
            {flows.map((flow) => {
              const active = flow.id === activeFlow.id;
              return (
                <button
                  key={flow.id}
                  type="button"
                  onClick={() => selectFlow(flow.id)}
                  className={`rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                    active ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                  }`}
                >
                  {flow.label}
                </button>
              );
            })}
          </div>
          {onOpenGoblinEasterEgg && (
            <button
              type="button"
              onClick={onOpenGoblinEasterEgg}
              title="Easter Egg: Goblinmine Homelab Diagram Blueprint"
              className="surface-chip rounded-xl p-2 ink-3 hover:ink-1 transition cursor-pointer"
              aria-label="Open Goblinmine Blueprint Easter Egg"
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Canvas + Non-Overlapping Side Inspector */}
      <div className="flex flex-col lg:flex-row gap-3">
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
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            nodesConnectable={false}
            fitView
            fitViewOptions={{ padding: 0.14 }}
            minZoom={0.4}
            maxZoom={1.5}
            proOptions={{ hideAttribution: true }}
          >
            <Background color="rgba(255,255,255,0.06)" gap={24} size={1} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>

        {selectedNode && (
          <aside className="liquid-glass-subtle w-full lg:w-[270px] shrink-0 rounded-2xl p-4 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold ink-1">{selectedNode.label}</p>
                  <p className="truncate text-[11px] ink-2">
                    {selectedNode.serverId ? `${selectedNode.serverId} · ` : ''}
                    {selectedNode.sublabel || selectedNode.kind}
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
                  {selectedInsight.summary}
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
                      {selectedContainer.cpuPercent ?? '—'}% · {selectedContainer.memoryUsedMb ?? '—'} MiB
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="mt-4 flex flex-wrap gap-1.5 pt-3 border-t border-white/10">
              {selectedNode.url && (
                <a
                  href={selectedNode.url}
                  target="_blank"
                  rel="noreferrer"
                  className="liquid-pill inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium"
                >
                  Open App <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {selectedNode.serverId && selectedNode.containerName && (
                <button
                  type="button"
                  onClick={() => onOpenLogs(selectedNode.serverId!, selectedNode.containerName!)}
                  className="surface-chip inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium ink-1 cursor-pointer"
                >
                  <ScrollText className="w-3 h-3" /> Logs
                </button>
              )}
              {dozzleUrl && selectedNode.containerName && (
                <a
                  href={dozzleUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="surface-chip inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] ink-2 hover:ink-1"
                >
                  Dozzle <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {selectedServer?.sshEnabled && (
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
    </section>
  );
};
