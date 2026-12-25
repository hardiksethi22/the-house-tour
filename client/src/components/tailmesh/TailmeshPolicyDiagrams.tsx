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
  useViewportStore,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import {
  CheckCircle2,
  Expand,
  FileCode2,
  GitBranch,
  Globe,
  KeyRound,
  Layers,
  LayoutGrid,
  List,
  Route,
  Search,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Shrink,
  Sparkles,
  Tag,
  Users,
  X,
} from 'lucide-react';
import type { TailmeshPeer, TailmeshSnapshot } from '../../../../shared/types';
import { usePrivacy } from '../../utils/privacy';
import { DetailSideCard } from '../DetailSideCard';
import { canvasAspectRatio } from './graphLayout';
import {
  POLICY_CARD_W,
  POLICY_COL_X,
  POLICY_FIRST_ROW_Y,
  POLICY_MAX_BADGES,
  orderByBarycenter,
  placeEdgeLabels,
  pointOnCurve,
  policyCardHeight,
  policyEdgeCurve,
  stackColumn,
  type Rect,
} from './policyLayout';

type PolicyLayerFilter = 'all' | 'acl' | 'grant' | 'ssh' | 'blocked';

interface PolicyDiagramNodeData extends Record<string, unknown> {
  column: 'authority' | 'source' | 'target';
  kind: 'group' | 'owner' | 'posture' | 'principal' | 'target' | 'subnet';
  title: string;
  subtitle?: string;
  badges: string[];
  matchedPeers: string[];
  attrs?: string[];
  isSelected: boolean;
  tone: 'sky' | 'peach' | 'mint' | 'lavender' | 'rose' | 'amber';
  onSelect: () => void;
}

interface PolicyDiagramEdgeData extends Record<string, unknown> {
  edgeKind: 'ownership' | 'acl' | 'grant' | 'ssh-check' | 'ssh-accept' | 'isolation-blocked' | 'isolation-allowed';
  label: string;
  laneOffset: number;
  labelT?: number;
  isSelected: boolean;
  onSelect: () => void;
}

interface SelectedPolicyInspection {
  title: string;
  subtitle: string;
  kind: string;
  details: string[];
  ports?: string[];
  matchedPeers?: string[];
  rawRules?: Array<{ title: string; body: string }>;
}

function splitTargetPort(raw: string): { target: string; ports: string } {
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    const idx = trimmed.indexOf(']:');
    if (idx > 0) return { target: trimmed.slice(0, idx + 1), ports: trimmed.slice(idx + 2) };
    return { target: trimmed, ports: '*' };
  }
  if (
    trimmed.startsWith('tag:') ||
    trimmed.startsWith('group:') ||
    trimmed.startsWith('autogroup:') ||
    trimmed.startsWith('posture:')
  ) {
    const first = trimmed.indexOf(':');
    const second = trimmed.indexOf(':', first + 1);
    if (second !== -1) {
      return { target: trimmed.slice(0, second), ports: trimmed.slice(second + 1) };
    }
    return { target: trimmed, ports: '*' };
  }
  const last = trimmed.lastIndexOf(':');
  if (last > 0 && !trimmed.includes('::')) {
    return { target: trimmed.slice(0, last), ports: trimmed.slice(last + 1) };
  }
  return { target: trimmed, ports: '*' };
}

function resolveMatchingPeers(
  selector: string,
  peers: TailmeshPeer[],
  groups: Record<string, string[]>,
  hosts: Record<string, string>,
): TailmeshPeer[] {
  const s = selector.trim();
  if (!s) return [];
  if (s === '*' || s === '*:*') return peers;
  if (s === 'autogroup:member') return peers.filter((p) => p.tags.length === 0);
  if (s === 'autogroup:tagged') return peers.filter((p) => p.tags.length > 0);
  if (s === 'autogroup:admin') {
    const admins = groups['group:admin'] || groups['group:admins'] || [];
    return peers.filter((p) => (p.userLogin && admins.includes(p.userLogin)) || p.tags.length === 0);
  }
  if (s.startsWith('tag:')) return peers.filter((p) => p.tags.includes(s));
  if (s.startsWith('group:')) {
    const members = groups[s] || [];
    return peers.filter((p) => p.userLogin && members.includes(p.userLogin));
  }
  const resolved = hosts[s] ?? s;
  return peers.filter(
    (p) =>
      p.tailscaleIp === resolved ||
      p.hostName.toLowerCase() === s.toLowerCase() ||
      p.nodeId === s ||
      p.approvedRoutes.includes(resolved),
  );
}

const POLICY_HEADER_H = 40;
const POLICY_HEADER_SIZE = { width: POLICY_CARD_W, height: POLICY_HEADER_H };

const PolicyColumnHeaderNode: React.FC<NodeProps<Node<{ title: string; subtitle: string }>>> = ({ data }) => (
  <div
    className="pointer-events-none flex flex-col justify-end border-b border-[var(--surface-border)] pb-1.5 px-1"
    style={{ width: POLICY_CARD_W, height: POLICY_HEADER_H }}
  >
    <div className="text-[10.5px] leading-4 font-semibold uppercase tracking-widest ink-3">{data.title}</div>
    <div className="text-[11px] leading-4 ink-2 truncate">{data.subtitle}</div>
  </div>
);

const TONE_CLASSES: Record<PolicyDiagramNodeData['tone'], string> = {
  sky: 'badge-sky',
  peach: 'badge-peach',
  mint: 'pill-ok',
  lavender: 'badge-lavender',
  rose: 'pill-err',
  amber: 'badge-amber',
};

const PolicyBlueprintNode: React.FC<NodeProps<Node<PolicyDiagramNodeData>>> = ({ data }) => {
  const privacy = usePrivacy();
  const Icon =
    data.kind === 'group'
      ? Users
      : data.kind === 'owner'
        ? KeyRound
        : data.kind === 'posture'
          ? ShieldCheck
          : data.kind === 'subnet'
            ? Route
            : data.kind === 'target'
              ? Server
              : Tag;

  return (
    <div
      onClick={(e) => {
        e.stopPropagation();
        data.onSelect();
      }}
      style={{
        width: POLICY_CARD_W,
        height: policyCardHeight({
          badges: data.badges.length,
          attrs: Boolean(data.attrs?.length),
          matched: data.matchedPeers.length > 0,
        }),
      }}
      className={`liquid-glass overflow-hidden rounded-2xl p-3 text-left transition-[border-color,background-color] duration-150 ease-[var(--ease-out)] cursor-pointer ${
        data.isSelected
          ? 'ring-2 ring-[#4f8ee8]/70 border-[var(--surface-border-strong)] shadow-xl'
          : '[@media(hover:hover)_and_(pointer:fine)]:hover:border-[var(--surface-border-strong)]'
      }`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-2 !w-2 !border-0 !bg-white/35"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!h-2 !w-2 !border-0 !bg-white/35"
      />

      <div className="flex h-8 items-center gap-2 min-w-0">
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border ${TONE_CLASSES[data.tone]}`}>
          <Icon className="w-3.5 h-3.5" />
        </span>
        <div className="min-w-0">
          <div className="truncate font-mono text-xs leading-4 font-semibold ink-1">
            {privacy.redactText(data.title)}
          </div>
          {data.subtitle && (
            <div className="truncate text-[10.5px] leading-4 ink-3">{privacy.redactText(data.subtitle)}</div>
          )}
        </div>
      </div>

      {data.badges.length > 0 && (
        <div className="mt-2 flex flex-col items-start gap-1">
          {data.badges.slice(0, POLICY_MAX_BADGES).map((b, i) => (
            <span
              key={i}
              className="surface-chip h-5 max-w-full truncate rounded-md px-1.5 font-mono text-[9.5px] leading-[18px] ink-2"
            >
              {privacy.redactText(b)}
            </span>
          ))}
        </div>
      )}

      {data.attrs && data.attrs.length > 0 && (
        <div className="mt-1.5 flex h-5 gap-1 overflow-hidden">
          {data.attrs.map((attr) => (
            <span
              key={attr}
              className="badge-peach h-5 shrink-0 rounded-md border px-1.5 font-mono text-[9.5px] leading-[18px]"
            >
              attr:{attr}
            </span>
          ))}
        </div>
      )}

      {data.matchedPeers.length > 0 && (
        <div className="mt-2 h-6 border-t border-[var(--surface-border)] pt-1.5 text-[10px] leading-4 ink-3 truncate">
          {data.matchedPeers.length} node{data.matchedPeers.length === 1 ? '' : 's'}:{' '}
          <span className="font-mono ink-2">{data.matchedPeers.join(', ')}</span>
        </div>
      )}
    </div>
  );
};

const PolicyFlowEdge: React.FC<EdgeProps<Edge<PolicyDiagramEdgeData>>> = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
}) => {
  if (!data) return null;

  const curve = policyEdgeCurve(sourceX, sourceY, targetX, targetY, data.laneOffset || 0);
  const { c1, c2 } = curve;
  const path = `M ${sourceX},${sourceY} C ${c1.x},${c1.y} ${c2.x},${c2.y} ${targetX},${targetY}`;
  const { x: midX, y: midY } = pointOnCurve(curve, data.labelT ?? 0.5);

  const styleMap: Record<
    PolicyDiagramEdgeData['edgeKind'],
    { stroke: string; dash?: string; pillClass: string; marker: string }
  > = {
    ownership: {
      stroke: 'rgba(167, 139, 250, 0.55)',
      dash: '4 4',
      pillClass: 'badge-lavender border',
      marker: 'url(#pol-arrow-owner)',
    },
    acl: {
      stroke: data.isSelected ? '#60a5fa' : 'rgba(96, 165, 250, 0.75)',
      pillClass: 'badge-sky border',
      marker: 'url(#pol-arrow-acl)',
    },
    grant: {
      stroke: data.isSelected ? '#fbbf24' : 'rgba(251, 191, 36, 0.85)',
      pillClass: 'badge-amber border',
      marker: 'url(#pol-arrow-grant)',
    },
    'ssh-check': {
      stroke: data.isSelected ? '#2dd4bf' : 'rgba(45, 212, 191, 0.85)',
      dash: '6 3',
      pillClass: 'pill-ok border',
      marker: 'url(#pol-arrow-ssh)',
    },
    'ssh-accept': {
      stroke: data.isSelected ? '#34d399' : 'rgba(52, 211, 153, 0.8)',
      pillClass: 'pill-ok border',
      marker: 'url(#pol-arrow-ssh)',
    },
    'isolation-blocked': {
      stroke: '#fb7185',
      dash: '5 4',
      pillClass: 'pill-err border',
      marker: 'url(#pol-arrow-blocked)',
    },
    'isolation-allowed': {
      stroke: '#34d399',
      pillClass: 'pill-ok border',
      marker: 'url(#pol-arrow-ssh)',
    },
  };

  const cfg = styleMap[data.edgeKind];

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={cfg.marker}
        style={{
          stroke: cfg.stroke,
          strokeWidth: data.isSelected ? 2.6 : 1.7,
          strokeDasharray: cfg.dash,
        }}
      />
      <EdgeLabelRenderer>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            data.onSelect();
          }}
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${midX}px, ${midY}px)`,
            pointerEvents: 'all',
          }}
          className={`nodrag nopan rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold backdrop-blur-md shadow-md cursor-pointer motion-safe:transition-[transform,border-color,background-color] motion-reduce:transition-[border-color,background-color] duration-150 ease-[var(--ease-out)] [@media(hover:hover)_and_(pointer:fine)]:hover:scale-105 whitespace-nowrap ${
            cfg.pillClass
          } ${data.isSelected ? 'ring-2 ring-white/60' : ''}`}
        >
          {data.label}
        </button>
      </EdgeLabelRenderer>
    </>
  );
};

const policyNodeTypes = {
  policyHeader: PolicyColumnHeaderNode,
  policyNode: PolicyBlueprintNode,
};

const policyEdgeTypes = {
  policyEdge: PolicyFlowEdge,
};

const POLICY_FIT = { padding: 0.06, maxZoom: 1 };

const AutoFitPolicyGraph: React.FC<{ fitKey: string }> = ({ fitKey }) => {
  const { fitView } = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  useEffect(() => {
    const t = window.setTimeout(() => {
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      void fitView({ ...POLICY_FIT, duration: reduceMotion ? 0 : 180 });
    }, 40);
    return () => window.clearTimeout(t);
  }, [fitView, fitKey, width, height]);
  return null;
};

interface TailmeshPolicyDiagramsProps {
  snapshot: TailmeshSnapshot;
}

export const TailmeshPolicyDiagrams: React.FC<TailmeshPolicyDiagramsProps> = ({ snapshot }) => {
  const privacy = usePrivacy();
  const [layerFilter, setLayerFilter] = useState<PolicyLayerFilter>('all');
  const [ruleSearch, setRuleSearch] = useState('');
  const [viewStyle, setViewStyle] = useState<'auto' | 'graph' | 'pipeline'>('auto');
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false,
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspection, setInspection] = useState<SelectedPolicyInspection | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 639px)');
    const sync = () => setIsMobileViewport(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  const policy = snapshot.policySummary;
  const groups = useMemo(() => policy.groups || {}, [policy.groups]);
  const hosts = useMemo(() => policy.hosts || {}, [policy.hosts]);
  const sshRules = useMemo(() => policy.sshRules || [], [policy.sshRules]);
  const nodeAttrs = useMemo(() => policy.nodeAttrs || [], [policy.nodeAttrs]);
  const postures = useMemo(() => policy.postures || {}, [policy.postures]);
  const policyTests = useMemo(() => policy.policyTests || [], [policy.policyTests]);
  const autoApprovers = policy.autoApprovers;

  const isPipelineView = viewStyle === 'pipeline' || (viewStyle === 'auto' && isMobileViewport && !isFullscreen);

  const isoPass = snapshot.isolationChecks.filter((c) => c.status === 'pass').length;

  // Build unified interactive Architecture Diagram nodes + edges
  const { rfNodes, rfEdges, pipelineItems, extent } = useMemo(() => {
    const nodes: Node[] = [];
    const edges: Edge<PolicyDiagramEdgeData>[] = [];
    const pipeline: Array<{
      id: string;
      kind: PolicyDiagramEdgeData['edgeKind'];
      badge: string;
      src: string[];
      dst: string[];
      meta: string;
      submeta?: string;
      inspection: SelectedPolicyInspection;
    }> = [];

    const authorityIds = new Set<string>();
    const sourceSelectors = new Set<string>();
    const targetSelectors = new Set<string>();

    Object.entries(policy.tagOwners || {}).forEach(([, owners]) => {
      owners.forEach((o) => authorityIds.add(o));
    });
    Object.keys(groups).forEach((g) => authorityIds.add(g));
    Object.keys(postures).forEach((p) => authorityIds.add(p));

    if (layerFilter === 'all' || layerFilter === 'acl' || layerFilter === 'grant') {
      for (const r of policy.rules) {
        if (layerFilter === 'acl' && r.ruleType !== 'acl') continue;
        if (layerFilter === 'grant' && r.ruleType !== 'grant') continue;
        r.src.forEach((s) => sourceSelectors.add(s));
        r.dst.forEach((d) => targetSelectors.add(splitTargetPort(d).target));
      }
    }

    if (layerFilter === 'all' || layerFilter === 'ssh') {
      for (const sRule of sshRules) {
        sRule.src.forEach((s) => sourceSelectors.add(s));
        sRule.dst.forEach((d) => targetSelectors.add(d));
      }
    }

    if (layerFilter === 'all' || layerFilter === 'blocked') {
      for (const iso of snapshot.isolationChecks) {
        const peer = snapshot.peers.find((p) => p.nodeId === iso.fromNodeId || p.id === iso.fromNodeId);
        const srcTag = peer?.tags[0] || peer?.hostName || iso.fromNodeId;
        sourceSelectors.add(srcTag);
        const matchedHostAlias = Object.entries(hosts).find(([, val]) => val === iso.targetHost || val.includes('/'));
        const dstPeer = snapshot.peers.find((p) => p.tailscaleIp === iso.targetHost || p.nodeId === iso.targetHost);
        const dstLabel = dstPeer?.tags[0] || dstPeer?.hostName || matchedHostAlias?.[0] || iso.targetHost;
        targetSelectors.add(dstLabel);
      }
    }

    const attrByTarget = new Map<string, string[]>();
    for (const na of nodeAttrs) {
      for (const t of na.target) {
        attrByTarget.set(t, [...(attrByTarget.get(t) || []), ...na.attr]);
      }
    }

    const authorityList = Array.from(authorityIds);
    const sourceList = Array.from(sourceSelectors);
    const targetList = Array.from(targetSelectors);

    // Headers
    nodes.push(
      {
        id: 'hdr:auth',
        type: 'policyHeader',
        position: { x: POLICY_COL_X[0], y: 0 },
        measured: POLICY_HEADER_SIZE,
        draggable: false,
        selectable: false,
        data: { title: 'Identity & Authority', subtitle: 'Groups · Tag Owners · Postures' },
      },
      {
        id: 'hdr:src',
        type: 'policyHeader',
        position: { x: POLICY_COL_X[1], y: 0 },
        measured: POLICY_HEADER_SIZE,
        draggable: false,
        selectable: false,
        data: { title: 'Source Principals', subtitle: 'Members · Tags · Workloads' },
      },
      {
        id: 'hdr:dst',
        type: 'policyHeader',
        position: { x: POLICY_COL_X[2], y: 0 },
        measured: POLICY_HEADER_SIZE,
        draggable: false,
        selectable: false,
        data: { title: 'Targets & Boundaries', subtitle: 'Services · Hosts · Subnets' },
      },
    );

    const makePeerNames = (sel: string) =>
      resolveMatchingPeers(sel, snapshot.peers, groups, hosts).map((p) =>
        privacy.redactHostName(p.nodeId || p.id, p.hostName),
      );

    authorityList.forEach((auth) => {
      const id = `auth:${auth}`;
      const isGroup = auth.startsWith('group:');
      const isPosture = auth.startsWith('posture:');
      const ownedTags = Object.entries(policy.tagOwners || {})
        .filter(([, owners]) => owners.includes(auth))
        .map(([t]) => t);
      const members = groups[auth] || postures[auth] || [];
      nodes.push({
        id,
        type: 'policyNode',
        position: { x: POLICY_COL_X[0], y: 0 },
        data: {
          column: 'authority',
          kind: isGroup ? 'group' : isPosture ? 'posture' : 'owner',
          title: auth,
          subtitle: isGroup
            ? `${members.length} member${members.length === 1 ? '' : 's'}`
            : isPosture
              ? `${members.length} predicate${members.length === 1 ? '' : 's'}`
              : 'Authority Principal',
          badges: isGroup || isPosture ? members : ownedTags.map((t) => `owns ${t}`),
          matchedPeers: makePeerNames(auth),
          isSelected: selectedId === id,
          tone: isPosture ? 'amber' : 'lavender',
          onSelect: () => {
            setSelectedId(id);
            setInspection({
              title: auth,
              subtitle: isGroup ? 'Tailscale Group' : isPosture ? 'Device Posture Policy' : 'Tag / Role Authority',
              kind: 'Authority',
              details: [
                ...(members.length > 0 ? members.map((m) => `Member / Rule: ${m}`) : []),
                ...(ownedTags.length > 0 ? [`Owns Tags: ${ownedTags.join(', ')}`] : []),
              ],
              matchedPeers: makePeerNames(auth),
            });
          },
        },
      });
    });

    sourceList.forEach((src) => {
      const id = `src:${src}`;
      const owners = policy.tagOwners?.[src];
      const matched = makePeerNames(src);
      nodes.push({
        id,
        type: 'policyNode',
        position: { x: POLICY_COL_X[1], y: 0 },
        data: {
          column: 'source',
          kind: 'principal',
          title: src,
          subtitle: owners ? `Owned by ${owners.join(', ')}` : 'Tailnet Principal',
          badges: owners ? owners.map((o) => `owner:${o}`) : [],
          matchedPeers: matched,
          attrs: attrByTarget.get(src),
          isSelected: selectedId === id,
          tone: src.startsWith('tag:') ? 'sky' : 'mint',
          onSelect: () => {
            setSelectedId(id);
            setInspection({
              title: src,
              subtitle: owners ? `Managed by ${owners.join(', ')}` : 'Source Principal Selector',
              kind: 'Source',
              details: [
                `Evaluated in ${(policy.rules || []).filter((r) => r.src.includes(src)).length} ACL/Grant rules`,
                `Evaluated in ${sshRules.filter((r) => r.src.includes(src)).length} Tailscale SSH rules`,
              ],
              matchedPeers: matched,
            });
          },
        },
      });

      // Link TagOwners / Authorities -> Source tags
      if (owners && layerFilter === 'all') {
        owners.forEach((owner) => {
          const authId = `auth:${owner}`;
          if (authorityIds.has(owner)) {
            const eId = `own:${authId}->${id}`;
            edges.push({
              id: eId,
              source: authId,
              target: id,
              type: 'policyEdge',
              data: {
                edgeKind: 'ownership',
                label: 'owns',
                laneOffset: 0,
                isSelected: selectedId === eId,
                onSelect: () => {
                  setSelectedId(eId);
                  setInspection({
                    title: `${owner} → ${src}`,
                    subtitle: 'Tag Ownership Delegation',
                    kind: 'tagOwners',
                    details: [`Only ${owner} may attach ${src} onto enrolled nodes.`],
                    matchedPeers: matched,
                  });
                },
              },
            });
          }
        });
      }
    });

    targetList.forEach((dst) => {
      const id = `dst:${dst}`;
      const matched = makePeerNames(dst);
      const isWildcard = dst === '*' || dst === '*:*';
      const isCidrOrHost = dst in hosts || dst.includes('/') || isWildcard;
      const approvedSubnets = isWildcard
        ? []
        : (snapshot.subnetZones || [])
            .filter(
              (z) =>
                dst === z.cidr ||
                hosts[dst] === z.cidr ||
                matched.some((m) => z.routerName.includes(m)),
            )
            .map((z) => z.cidr);

      nodes.push({
        id,
        type: 'policyNode',
        position: { x: POLICY_COL_X[2], y: 0 },
        data: {
          column: 'target',
          kind: isCidrOrHost ? 'subnet' : 'target',
          title: dst,
          subtitle: isWildcard
            ? 'Wildcard Tailnet Scope'
            : hosts[dst]
              ? `Alias → ${hosts[dst]}`
              : approvedSubnets.length > 0
                ? `Subnet ${approvedSubnets.join(', ')}`
                : 'Destination Selector',
          badges: [
            ...(hosts[dst] ? [`CIDR ${hosts[dst]}`] : []),
            ...(autoApprovers?.exitNode?.includes(dst) ? ['AutoApprove Exit Node'] : []),
          ],
          matchedPeers: matched,
          attrs: attrByTarget.get(dst),
          isSelected: selectedId === id,
          tone: dst === '*:*' ? 'peach' : isCidrOrHost ? 'amber' : 'sky',
          onSelect: () => {
            setSelectedId(id);
            setInspection({
              title: dst,
              subtitle: hosts[dst] ? `Host Alias (${hosts[dst]})` : 'Policy Destination Target',
              kind: 'Target',
              details: [
                ...(attrByTarget.get(dst)?.length ? [`NodeAttrs: ${attrByTarget.get(dst)!.join(', ')}`] : []),
                ...(autoApprovers?.exitNode?.includes(dst) ? ['Auto-approved as Tailscale Exit Node'] : []),
              ],
              matchedPeers: matched,
            });
          },
        },
      });
    });

    // Helper for lane offsets between (srcNode, dstNode)
    const rawConnections: Array<{
      id: string;
      srcNode: string;
      dstNode: string;
      kind: PolicyDiagramEdgeData['edgeKind'];
      label: string;
      inspection: SelectedPolicyInspection;
    }> = [];

    if (layerFilter === 'all' || layerFilter === 'acl' || layerFilter === 'grant') {
      for (const r of policy.rules) {
        if (layerFilter === 'acl' && r.ruleType !== 'acl') continue;
        if (layerFilter === 'grant' && r.ruleType !== 'grant') continue;

        const hasApps = Boolean(r.grantApps && Object.keys(r.grantApps).length > 0);
        const portSummary = r.ports.includes('*')
          ? '*:*'
          : r.ports.length <= 2
            ? r.ports.map((p) => `:${p}`).join(', ')
            : `:${r.ports[0]}, :${r.ports[1]} +${r.ports.length - 2}`;
        const edgeLabel =
          r.ruleType === 'grant'
            ? `Grant ${portSummary}${hasApps ? ' +L7' : ''}`
            : `ACL ${portSummary}`;

        pipeline.push({
          id: `rule-${r.index}`,
          kind: r.ruleType === 'grant' ? 'grant' : 'acl',
          badge: r.ruleType === 'grant' ? (hasApps ? 'GRANT + L7 APP' : 'GRANT') : 'ACL ACCEPT',
          src: r.src,
          dst: r.dst,
          meta: r.ports.includes('*') ? 'All ports (*:*)' : `Ports ${r.ports.map((p) => `:${p}`).join(', ')}`,
          submeta: hasApps ? `Apps: ${Object.keys(r.grantApps!).join(', ')}` : r.ipProto ? `Proto: ${r.ipProto.join(', ')}` : undefined,
          inspection: {
            title: `${r.ruleType.toUpperCase()} Rule #${r.index + 1}`,
            subtitle: `${r.src.join(', ')} → ${r.dst.join(', ')}`,
            kind: r.ruleType === 'grant' ? 'Tailscale Grant' : 'Tailscale ACL',
            ports: r.ports,
            details: [
              ...(r.srcPosture ? [`Required Posture: ${r.srcPosture.join(', ')}`] : []),
              ...(hasApps ? [`L7 App Capabilities: ${JSON.stringify(r.grantApps)}`] : []),
            ],
          },
        });

        r.src.forEach((s) => {
          r.dst.forEach((rawD) => {
            const { target, ports } = splitTargetPort(rawD);
            const splitPorts = ports.split(',').filter(Boolean);
            const concisePorts =
              ports === '*'
                ? '*:*'
                : splitPorts.length <= 2
                  ? splitPorts.map((p) => `:${p}`).join(', ')
                  : `:${splitPorts[0]}, :${splitPorts[1]} +${splitPorts.length - 2}`;
            rawConnections.push({
              id: `e:${r.index}:${s}->${target}`,
              srcNode: `src:${s}`,
              dstNode: `dst:${target}`,
              kind: r.ruleType === 'grant' ? 'grant' : 'acl',
              label: r.ruleType === 'acl' && ports !== '*' ? `ACL ${concisePorts}` : edgeLabel,
              inspection: {
                title: `${r.ruleType.toUpperCase()} Rule #${r.index + 1}`,
                subtitle: `${s} → ${target}`,
                kind: r.ruleType === 'grant' ? 'Grant Rule' : 'ACL Rule',
                ports: r.ports,
                details: [
                  `Sources: ${r.src.join(', ')}`,
                  `Targets: ${r.dst.join(', ')}`,
                  ...(hasApps ? [`L7 Apps: ${JSON.stringify(r.grantApps)}`] : []),
                ],
                matchedPeers: [
                  ...makePeerNames(s).map((n) => `src:${n}`),
                  ...makePeerNames(target).map((n) => `dst:${n}`),
                ],
              },
            });
          });
        });
      }
    }

    if (layerFilter === 'all' || layerFilter === 'ssh') {
      for (const sRule of sshRules) {
        const edgeKind: PolicyDiagramEdgeData['edgeKind'] = sRule.action === 'check' ? 'ssh-check' : 'ssh-accept';
        const periodLabel = sRule.checkPeriod ? ` (${sRule.checkPeriod})` : '';

        pipeline.push({
          id: `ssh-${sRule.index}`,
          kind: edgeKind,
          badge: sRule.action === 'check' ? `SSH CHECK${periodLabel}` : 'SSH ACCEPT',
          src: sRule.src,
          dst: sRule.dst,
          meta: `Users: ${sRule.users.join(', ')}`,
          submeta: sRule.recorder ? `Session recorder: ${sRule.recorder.join(', ')}` : undefined,
          inspection: {
            title: `Tailscale SSH #${sRule.index + 1} (${sRule.action.toUpperCase()})`,
            subtitle: `${sRule.src.join(', ')} → ${sRule.dst.join(', ')}`,
            kind: 'Tailscale SSH',
            details: [
              `Allowed OS Users: ${sRule.users.join(', ')}`,
              ...(sRule.checkPeriod ? [`Re-auth Check Period: ${sRule.checkPeriod}`] : []),
              ...(sRule.recorder ? [`Recorder Nodes: ${sRule.recorder.join(', ')}`] : []),
            ],
          },
        });

        sRule.src.forEach((s) => {
          sRule.dst.forEach((d) => {
            rawConnections.push({
              id: `ssh:${sRule.index}:${s}->${d}`,
              srcNode: `src:${s}`,
              dstNode: `dst:${d}`,
              kind: edgeKind,
              label: `SSH ${sRule.action}${periodLabel}`,
              inspection: {
                title: `Tailscale SSH (${sRule.action.toUpperCase()})`,
                subtitle: `${s} → ${d}`,
                kind: 'Tailscale SSH Rule',
                details: [
                  `Users: ${sRule.users.join(', ')}`,
                  ...(sRule.checkPeriod ? [`Check Period: ${sRule.checkPeriod}`] : []),
                ],
              },
            });
          });
        });
      }
    }

    if (layerFilter === 'all' || layerFilter === 'blocked') {
      for (const iso of snapshot.isolationChecks) {
        if (iso.expect !== 'blocked') continue;
        const peer = snapshot.peers.find((p) => p.nodeId === iso.fromNodeId || p.id === iso.fromNodeId);
        const srcTag = peer?.tags[0] || peer?.hostName || iso.fromNodeId;
        const matchedHostAlias = Object.entries(hosts).find(([, val]) => val === iso.targetHost || val.includes('/'));
        const dstPeer = snapshot.peers.find((p) => p.tailscaleIp === iso.targetHost || p.nodeId === iso.targetHost);
        const dstLabel = dstPeer?.tags[0] || dstPeer?.hostName || matchedHostAlias?.[0] || iso.targetHost;

        pipeline.push({
          id: `iso-${iso.id}`,
          kind: 'isolation-blocked',
          badge: `BLOCKED ASSERTION · ${iso.status.toUpperCase()}`,
          src: [srcTag],
          dst: [`${dstLabel}:${iso.port}`],
          meta: iso.detail || `Expected blocked TCP :${iso.port}`,
          submeta: iso.description,
          inspection: {
            title: iso.name,
            subtitle: `Zero-Trust Isolation (${iso.status.toUpperCase()})`,
            kind: 'Expected Isolation',
            ports: [String(iso.port)],
            details: [
              `From: ${peer?.hostName || iso.fromNodeId} → ${iso.targetHost}:${iso.port}`,
              `Expect: ${iso.expect.toUpperCase()}`,
              ...(iso.detail ? [iso.detail] : []),
              ...(iso.description ? [iso.description] : []),
            ],
          },
        });

        rawConnections.push({
          id: `iso:${iso.id}`,
          srcNode: `src:${srcTag}`,
          dstNode: `dst:${dstLabel}`,
          kind: 'isolation-blocked',
          label: `Block :${iso.port} (${iso.status.toUpperCase()})`,
          inspection: {
            title: iso.name,
            subtitle: `Expected Blocked (${iso.status.toUpperCase()})`,
            kind: 'Isolation Boundary',
            ports: [String(iso.port)],
            details: [iso.detail || '', iso.description || ''].filter(Boolean),
          },
        });
      }
    }

    // Group edges sharing same srcNode->dstNode so labels & curves fan out with zero overlap
    const pairBuckets = new Map<string, typeof rawConnections>();
    for (const c of rawConnections) {
      const k = `${c.srcNode}->${c.dstNode}`;
      const list = pairBuckets.get(k) || [];
      list.push(c);
      pairBuckets.set(k, list);
    }

    for (const bucket of pairBuckets.values()) {
      bucket.forEach((conn, idx) => {
        const centered = idx - (bucket.length - 1) / 2;
        const laneOffset = centered * 62;
        edges.push({
          id: conn.id,
          source: conn.srcNode,
          target: conn.dstNode,
          type: 'policyEdge',
          data: {
            edgeKind: conn.kind,
            label: privacy.redactText(conn.label),
            laneOffset,
            isSelected: selectedId === conn.id,
            onSelect: () => {
              setSelectedId(conn.id);
              setInspection(conn.inspection);
            },
          },
        });
      });
    }

    // Layout: targets follow the mean row of the sources that reach them (fewer crossings),
    // every column stacks its content-sized cards with an even gap, then labels are placed.
    const sourceRow = new Map(sourceList.map((src, i) => [`src:${src}`, i]));
    const reachedFrom = new Map<string, number[]>();
    for (const c of rawConnections) {
      const row = sourceRow.get(c.srcNode);
      if (row === undefined) continue;
      reachedFrom.set(c.dstNode, [...(reachedFrom.get(c.dstNode) || []), row]);
    }
    const cardsIn = (prefix: string) => nodes.filter((n) => n.id.startsWith(prefix));
    const columns = [
      cardsIn('auth:'),
      cardsIn('src:'),
      orderByBarycenter(cardsIn('dst:'), (n) => reachedFrom.get(n.id) || []),
    ];
    const rects = new Map<string, Rect>();
    columns.forEach((column, col) => {
      const heights = column.map((n) => {
        const d = n.data as PolicyDiagramNodeData;
        return policyCardHeight({ badges: d.badges.length, attrs: Boolean(d.attrs?.length), matched: d.matchedPeers.length > 0 });
      });
      const ys = stackColumn(heights, POLICY_FIRST_ROW_Y);
      column.forEach((n, i) => {
        n.position = { x: POLICY_COL_X[col], y: ys[i] };
        n.measured = { width: POLICY_CARD_W, height: heights[i] };
        rects.set(n.id, { x: n.position.x, y: ys[i], w: POLICY_CARD_W, h: heights[i] });
      });
    });

    // Handles sit centred on the card's side edges (8px wide).
    const labelRequests = edges.flatMap((e) => {
      const s = rects.get(e.source);
      const t = rects.get(e.target);
      if (!s || !t || !e.data) return [];
      const curve = policyEdgeCurve(s.x + s.w + 4, s.y + s.h / 2, t.x - 4, t.y + t.h / 2, e.data.laneOffset);
      return [{ id: e.id, curve, text: e.data.label }];
    });
    labelRequests.sort((a, b) => b.text.length - a.text.length);
    const obstacles: Rect[] = [
      ...rects.values(),
      ...POLICY_COL_X.map((x) => ({ x, y: 0, w: POLICY_CARD_W, h: POLICY_HEADER_H })),
    ];
    const labelTs = placeEdgeLabels(labelRequests, obstacles);
    for (const e of edges) if (e.data) e.data.labelT = labelTs.get(e.id);

    const bottom = Math.max(POLICY_HEADER_H, ...[...rects.values()].map((r) => r.y + r.h));
    const extent = { minX: 0, minY: 0, maxX: POLICY_COL_X[2] + POLICY_CARD_W, maxY: bottom };

    return { rfNodes: nodes, rfEdges: edges, pipelineItems: pipeline, extent };
  }, [
    policy.tagOwners,
    policy.rules,
    groups,
    hosts,
    postures,
    nodeAttrs,
    autoApprovers,
    sshRules,
    snapshot.isolationChecks,
    snapshot.peers,
    snapshot.subnetZones,
    layerFilter,
    selectedId,
    privacy,
  ]);

  const filteredPipelineItems = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return pipelineItems;
    return pipelineItems.filter(
      (item) =>
        item.badge.toLowerCase().includes(q) ||
        item.src.some((s) => s.toLowerCase().includes(q)) ||
        item.dst.some((d) => d.toLowerCase().includes(q)) ||
        item.meta.toLowerCase().includes(q) ||
        (item.submeta && item.submeta.toLowerCase().includes(q)),
    );
  }, [pipelineItems, ruleSearch]);

  const fitKey = `${layerFilter}-${rfNodes.length}-${rfEdges.length}-${isFullscreen ? 'fs' : 'in'}`;

  const canvasSection = (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-[75] flex flex-col h-dvh w-screen bg-[var(--bg-canvas)] overflow-hidden'
          : 'flow-canvas relative flex flex-col overflow-hidden rounded-2xl'
      }
    >
      {/* Top Frosted Diagram Legend & Fullscreen Bar */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--surface-panel-header)] backdrop-blur-md px-3 py-2 shrink-0 ${
          isFullscreen ? 'pt-[max(0.5rem,env(safe-area-inset-top,0px))]' : ''
        }`}
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium ink-2">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 rounded bg-sky-400" />
            ACL
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 rounded bg-amber-400" />
            Grant + L7
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 border-t-2 border-dashed border-teal-400" />
            SSH Rule
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 border-t-2 border-dashed border-rose-400" />
            Blocked
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-[2.5px] w-3.5 border-t-2 border-dotted border-violet-400" />
            Tag Owner
          </span>
        </div>

        <button
          type="button"
          onClick={() => setIsFullscreen((v) => !v)}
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

      {/* Sized to the diagram's shape so it opens readable, within the viewport */}
      <div
        className={
          isFullscreen ? 'relative flex-1 min-h-0' : 'relative w-full min-h-[420px] max-h-[calc(100dvh-180px)]'
        }
        style={isFullscreen ? undefined : { aspectRatio: canvasAspectRatio(extent, 640) }}
      >
        <svg className="absolute h-0 w-0 pointer-events-none" aria-hidden="true">
          <defs>
            {[
              { id: 'pol-arrow-owner', fill: '#a78bfa' },
              { id: 'pol-arrow-acl', fill: '#60a5fa' },
              { id: 'pol-arrow-grant', fill: '#fbbf24' },
              { id: 'pol-arrow-ssh', fill: '#2dd4bf' },
              { id: 'pol-arrow-blocked', fill: '#fb7185' },
            ].map((m) => (
              <marker
                key={m.id}
                id={m.id}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto"
              >
                <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill={m.fill} />
              </marker>
            ))}
          </defs>
        </svg>

        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={policyNodeTypes}
          edgeTypes={policyEdgeTypes}
          nodesConnectable={false}
          preventScrolling={isFullscreen}
          fitView
          fitViewOptions={POLICY_FIT}
          minZoom={0.22}
          maxZoom={1.5}
          proOptions={{ hideAttribution: true }}
        >
          <AutoFitPolicyGraph fitKey={fitKey} />
          <Background color="rgba(255,255,255,0.05)" gap={24} size={1} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );

  const tagEntries = Object.entries(policy.tagOwners || {});
  const groupEntries = Object.entries(groups);
  const hostEntries = Object.entries(hosts);
  const postureEntries = Object.entries(postures);

  return (
    <div className="space-y-4">
      {/* Top Architecture Summary Strip */}
      <section className="liquid-glass rounded-3xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="surface-chip flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--surface-border)]">
              <FileCode2 className="w-4 h-4 ink-1" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm sm:text-base font-semibold tracking-tight ink-1">
                  Tailscale Policy & Zero-Trust Blueprint
                </h3>
                <span className="badge-sky rounded-full border px-2 py-0.5 font-mono text-[10.5px]">
                  {policy.source}
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 font-mono text-[10.5px] ${
                    policy.warnings.length === 0 ? 'pill-ok' : 'pill-warn'
                  }`}
                >
                  {policy.warnings.length === 0 ? 'Hygiene Clean' : `${policy.warnings.length} warnings`}
                </span>
              </div>
              <p className="mt-0.5 text-xs ink-2">
                Interactive map of tag delegation, ACLs, L7 Grants, Tailscale SSH checks, auto-approved routes & isolation probes.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Layer Filter Strip */}
            <div
              role="group"
              aria-label="Filter policy layers"
              className="surface-chip flex flex-nowrap items-center gap-0.5 rounded-2xl p-1 max-w-full overflow-x-auto scrollbar-none"
            >
              {(
                [
                  { id: 'all', label: 'All Layers' },
                  { id: 'acl', label: `ACLs (${policy.aclsCount})` },
                  { id: 'grant', label: `Grants (${policy.grantsCount})` },
                  { id: 'ssh', label: `SSH (${policy.sshCount ?? sshRules.length})` },
                  { id: 'blocked', label: `Blocks (${snapshot.isolationChecks.filter((c) => c.expect === 'blocked').length})` },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setLayerFilter(item.id)}
                  className={`rounded-xl px-2.5 py-1 min-h-[30px] text-[11px] font-medium transition cursor-pointer shrink-0 whitespace-nowrap ${
                    layerFilter === item.id ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Canvas vs Pipeline Switcher */}
            <div className="surface-chip flex items-center gap-0.5 rounded-xl p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setViewStyle('graph')}
                className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                  !isPipelineView ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1'
                }`}
              >
                <LayoutGrid className="w-3 h-3" />
                <span>Diagram</span>
              </button>
              <button
                type="button"
                onClick={() => setViewStyle('pipeline')}
                className={`inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium cursor-pointer transition ${
                  isPipelineView ? 'liquid-pill ink-1' : 'ink-3 hover:ink-1'
                }`}
              >
                <List className="w-3 h-3" />
                <span>Flows</span>
              </button>
            </div>
          </div>
        </div>

        {/* Compact Metrics Pill Grid (compact enough on mobile so Diagram sits higher) */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {[
            { label: 'Groups', value: policy.groupsCount, sub: 'RBAC' },
            { label: 'Tags', value: policy.tagOwnersCount, sub: 'Owned' },
            { label: 'ACLs/Grants', value: policy.aclsCount + policy.grantsCount, sub: `${policy.grantsCount} L7` },
            { label: 'SSH Rules', value: policy.sshCount ?? sshRules.length, sub: `${sshRules.filter((r) => r.action === 'check').length} check` },
            { label: 'Tests', value: policy.testsCount ?? policyTests.length, sub: 'HuJSON' },
            { label: 'Isolation', value: `${isoPass}/${snapshot.isolationChecks.length}`, sub: 'Probes' },
          ].map((stat) => (
            <div key={stat.label} className="surface-chip rounded-2xl px-2.5 py-2">
              <div className="text-[10px] font-medium ink-3 truncate">{stat.label}</div>
              <div className="mt-0.5 text-sm sm:text-base font-semibold font-mono ink-1 tabular-nums">{stat.value}</div>
              <div className="text-[9.5px] ink-3 truncate">{stat.sub}</div>
            </div>
          ))}
        </div>

        {/* Interactive Flow Diagram (ReactFlow on desktop or toggled, scrollable Flow List on mobile) */}
        {!policy.loaded && snapshot.isolationChecks.length === 0 ? (
          <div className="surface-chip rounded-2xl p-8 text-center text-xs ink-3 space-y-2">
            <Shield className="mx-auto w-7 h-7 ink-3" />
            <p className="text-sm font-semibold ink-1">No HuJSON Policy Loaded</p>
            <p>
              Set <code className="font-mono ink-1">tailscale.policySource: local-file</code> or{' '}
              <code className="font-mono ink-1">tailscale-api</code> in your homelab config to diagram ACLs, Grants & SSH rules.
            </p>
          </div>
        ) : isPipelineView ? (
          <div className="space-y-2.5">
            {filteredPipelineItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSelectedId(item.id);
                  setInspection(item.inspection);
                }}
                className="liquid-glass-subtle card-interactive w-full rounded-2xl p-3.5 text-left cursor-pointer space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      item.kind === 'isolation-blocked'
                        ? 'pill-err'
                        : item.kind === 'grant'
                          ? 'badge-amber'
                          : item.kind.startsWith('ssh')
                            ? 'pill-ok'
                            : 'badge-sky'
                    }`}
                  >
                    {item.badge}
                  </span>
                  <span className="font-mono text-[11px] ink-2 truncate">{privacy.redactText(item.meta)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs ink-1">
                  {item.src.map((s) => (
                    <span key={s} className="surface-chip rounded-lg px-2 py-0.5">
                      {privacy.redactText(s)}
                    </span>
                  ))}
                  <span className="ink-3">→</span>
                  {item.dst.map((d) => (
                    <span key={d} className="surface-chip rounded-lg px-2 py-0.5">
                      {privacy.redactText(d)}
                    </span>
                  ))}
                </div>
                {item.submeta && (
                  <p className="text-[11px] ink-3 truncate">{privacy.redactText(item.submeta)}</p>
                )}
              </button>
            ))}
          </div>
        ) : isFullscreen && typeof document !== 'undefined' ? (
          createPortal(canvasSection, document.body)
        ) : (
          canvasSection
        )}
      </section>

      {/* Bottom Blueprint Grids: Ownership & Primitives + Rule Flow Catalog + Assertions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Identities, Tag Ownership, Hosts, AutoApprovers, Postures, NodeAttrs */}
        <section className="liquid-glass lg:col-span-5 rounded-3xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 ink-2" />
            <h3 className="text-sm font-semibold ink-1">Identities, Tags & Topology Primitives</h3>
          </div>

          {tagEntries.length > 0 && (
            <div className="space-y-2">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                Tag Ownership Hierarchy
              </div>
              <div className="space-y-1.5">
                {tagEntries.map(([tag, owners]) => {
                  const matched = resolveMatchingPeers(tag, snapshot.peers, groups, hosts);
                  return (
                    <div key={tag} className="surface-chip rounded-2xl p-2.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="badge-sky inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-[11px] font-semibold">
                          <Tag className="w-3 h-3" />
                          {privacy.redactText(tag)}
                        </span>
                        <span className="font-mono text-[10.5px] ink-3">
                          {matched.length} attached peer{matched.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-[11px] font-mono ink-2">
                        <span className="ink-3">owned by</span>
                        {owners.map((o) => (
                          <span key={o} className="badge-lavender rounded-md border px-1.5 py-0.5">
                            {privacy.redactText(o)}
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {groupEntries.length > 0 && (
            <div className="space-y-2">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                Groups & RBAC Members
              </div>
              <div className="space-y-1.5">
                {groupEntries.map(([groupName, members]) => (
                  <div key={groupName} className="surface-chip rounded-2xl p-2.5 space-y-1">
                    <div className="font-mono text-xs font-semibold ink-1">{privacy.redactText(groupName)}</div>
                    <div className="flex flex-wrap gap-1">
                      {members.map((m) => (
                        <span key={m} className="surface-chip rounded-md px-2 py-0.5 font-mono text-[10.5px] ink-2">
                          {privacy.redactText(m)}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {(hostEntries.length > 0 || autoApprovers?.routes || (autoApprovers?.exitNode?.length ?? 0) > 0) && (
            <div className="space-y-2">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                Host Aliases & AutoApprovers
              </div>
              <div className="space-y-1.5">
                {hostEntries.map(([alias, target]) => (
                  <div key={alias} className="surface-chip flex items-center justify-between gap-2 rounded-xl px-3 py-1.5 font-mono text-[11px]">
                    <span className="font-semibold ink-1">{privacy.redactText(alias)}</span>
                    <span className="ink-2">{privacy.redactText(target)}</span>
                  </div>
                ))}
                {autoApprovers?.routes &&
                  Object.entries(autoApprovers.routes).map(([cidr, approvers]) => (
                    <div key={cidr} className="badge-peach flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-1.5 font-mono text-[11px]">
                      <span className="inline-flex items-center gap-1 font-semibold">
                        <Route className="w-3 h-3" /> Route {privacy.redactText(cidr)}
                      </span>
                      <span>by {approvers.join(', ')}</span>
                    </div>
                  ))}
                {autoApprovers?.exitNode && autoApprovers.exitNode.length > 0 && (
                  <div className="pill-ok flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-1.5 font-mono text-[11px]">
                    <span className="inline-flex items-center gap-1 font-semibold">
                      <Globe className="w-3 h-3" /> Exit Nodes Auto-Approved
                    </span>
                    <span>{autoApprovers.exitNode.join(', ')}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {(postureEntries.length > 0 || nodeAttrs.length > 0) && (
            <div className="space-y-2">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                Postures & Node Attributes
              </div>
              <div className="space-y-1.5">
                {postureEntries.map(([name, checks]) => (
                  <div key={name} className="surface-chip rounded-xl p-2.5 space-y-1">
                    <div className="font-mono text-[11px] font-semibold ink-1">{name}</div>
                    <div className="font-mono text-[10.5px] ink-3">{checks.join(' && ')}</div>
                  </div>
                ))}
                {nodeAttrs.map((na, i) => (
                  <div key={i} className="surface-chip flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-1.5 font-mono text-[11px]">
                    <span className="ink-1">{na.target.join(', ')}</span>
                    <span className="badge-amber rounded-md border px-2 py-0.5">{na.attr.join(', ')}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Right: Rule Book Catalog + HuJSON Tests + Isolation Checks */}
        <section className="liquid-glass lg:col-span-7 rounded-3xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranch className="w-4 h-4 ink-2" />
              <h3 className="text-sm font-semibold ink-1">
                Policy Rules & Zero-Trust Assertions ({filteredPipelineItems.length})
              </h3>
            </div>
            <div className="relative w-full sm:w-52">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
              <input
                type="text"
                value={ruleSearch}
                onChange={(e) => setRuleSearch(e.target.value)}
                placeholder="Filter tags, ports, SSH..."
                aria-label="Filter policy rules"
                className="surface-chip w-full rounded-2xl pl-8 pr-7 py-1.5 text-xs ink-1 placeholder:text-zinc-500 focus:outline-none"
              />
              {ruleSearch && (
                <button
                  type="button"
                  onClick={() => setRuleSearch('')}
                  aria-label="Clear rule filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 ink-3 hover:ink-1 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className="space-y-2 max-h-[420px] overflow-y-auto scroll-pane pr-0.5">
            {filteredPipelineItems.map((item) => (
              <div
                key={item.id}
                onClick={() => {
                  setSelectedId(item.id);
                  setInspection(item.inspection);
                }}
                className="liquid-glass-subtle card-interactive rounded-2xl p-3 cursor-pointer space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      item.kind === 'isolation-blocked'
                        ? 'pill-err'
                        : item.kind === 'grant'
                          ? 'badge-amber'
                          : item.kind.startsWith('ssh')
                            ? 'pill-ok'
                            : 'badge-sky'
                    }`}
                  >
                    {item.badge}
                  </span>
                  <span className="font-mono text-[11px] ink-2">{privacy.redactText(item.meta)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs ink-1">
                  {item.src.map((s) => (
                    <span key={s} className="surface-chip rounded-lg px-2 py-0.5">
                      {privacy.redactText(s)}
                    </span>
                  ))}
                  <span className="ink-3">──▶</span>
                  {item.dst.map((d) => (
                    <span key={d} className="surface-chip rounded-lg px-2 py-0.5">
                      {privacy.redactText(d)}
                    </span>
                  ))}
                </div>
                {item.submeta && (
                  <div className="flex items-center gap-1.5 text-[11px] ink-3 font-mono">
                    <Sparkles className="w-3 h-3 shrink-0" />
                    <span className="truncate">{privacy.redactText(item.submeta)}</span>
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* HuJSON Unit Tests & Isolation Expectations */}
          {(policyTests.length > 0 || snapshot.isolationChecks.length > 0) && (
            <div className="space-y-2.5 border-t border-[var(--surface-border)] pt-3">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                Declarative Policy Tests & Live Verification
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {policyTests.map((t) => (
                  <div key={t.index} className="surface-chip rounded-2xl p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold ink-1">
                        Test #{t.index + 1} · {privacy.redactText(t.src)}
                      </span>
                      <span className="pill-ok rounded-full border px-2 py-0.5 font-mono text-[10px]">
                        HuJSON test
                      </span>
                    </div>
                    {t.accept && t.accept.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 text-[10.5px] font-mono">
                        <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                        {t.accept.map((a) => (
                          <span key={a} className="pill-ok rounded-md border px-1.5 py-0.5">
                            {privacy.redactText(a)}
                          </span>
                        ))}
                      </div>
                    )}
                    {t.deny && t.deny.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1 text-[10.5px] font-mono">
                        <ShieldOff className="w-3 h-3 text-rose-400 shrink-0" />
                        {t.deny.map((d) => (
                          <span key={d} className="pill-err rounded-md border px-1.5 py-0.5">
                            {privacy.redactText(d)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}

                {snapshot.isolationChecks.map((iso) => (
                  <div
                    key={iso.id}
                    className={`rounded-2xl border p-3 space-y-1 ${
                      iso.status === 'pass' ? 'pill-ok' : iso.status === 'fail' ? 'pill-err' : 'surface-chip ink-2'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold truncate">{privacy.redactText(iso.name)}</span>
                      <span className="font-mono text-[10px] uppercase shrink-0">{iso.status}</span>
                    </div>
                    {iso.detail && (
                      <p className="font-mono text-[10.5px] opacity-85 line-clamp-2">
                        {privacy.redactText(iso.detail)}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {policy.warnings.length > 0 && (
            <div className="space-y-1.5 border-t border-[var(--surface-border)] pt-3">
              <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                Static Policy Hygiene Findings
              </div>
              {policy.warnings.map((w) => (
                <div
                  key={w.id}
                  className={`rounded-2xl border p-3 text-xs space-y-0.5 ${
                    w.severity === 'warn' ? 'pill-warn' : 'surface-chip ink-2'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>{privacy.redactText(w.title)}</span>
                  </div>
                  <p className="text-[11px] opacity-85">{privacy.redactText(w.detail)}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Interactive Selection Detail Card / Bottom Sheet */}
      <DetailSideCard
        open={Boolean(inspection)}
        title={inspection ? privacy.redactText(inspection.title) : ''}
        subtitle={inspection ? privacy.redactText(inspection.subtitle) : undefined}
        onClose={() => {
          setSelectedId(null);
          setInspection(null);
        }}
      >
        {inspection && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              <span className="badge-sky rounded-full border px-2.5 py-0.5 font-mono text-[11px]">
                {inspection.kind}
              </span>
              {inspection.ports?.map((p) => (
                <span key={p} className="surface-chip rounded-full px-2.5 py-0.5 font-mono text-[11px] ink-1">
                  :{p}
                </span>
              ))}
            </div>

            {inspection.details.length > 0 && (
              <div className="space-y-1.5">
                {inspection.details.map((d, i) => (
                  <div key={i} className="surface-chip rounded-xl px-3 py-2 font-mono text-xs ink-1 break-words">
                    {privacy.redactText(d)}
                  </div>
                ))}
              </div>
            )}

            {inspection.matchedPeers && inspection.matchedPeers.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider ink-3">
                  Matched Tailnet Nodes
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {inspection.matchedPeers.map((mp) => (
                    <span key={mp} className="badge-lavender rounded-lg border px-2 py-0.5 font-mono text-[11px]">
                      {privacy.redactText(mp)}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </DetailSideCard>
    </div>
  );
};
