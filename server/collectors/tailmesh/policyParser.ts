import net from 'node:net';
import type {
  TailmeshAutoApproversSummary,
  TailmeshEdge,
  TailmeshIsolationSummary,
  TailmeshNodeAttrSummary,
  TailmeshPeer,
  TailmeshPolicyRuleSummary,
  TailmeshPolicySummary,
  TailmeshPolicyTestCase,
  TailmeshPolicyWarning,
  TailmeshReachabilityCell,
  TailmeshSshRuleSummary,
} from '../../../shared/types.js';

interface RawTailscaleAclEntry {
  action?: string;
  src?: string[];
  dst?: string[];
  proto?: string;
  srcPosture?: string[];
}

interface RawTailscaleGrantEntry {
  src?: string[];
  dst?: string[];
  ip?: string[];
  app?: Record<string, unknown>;
  srcPosture?: string[];
}

interface RawTailscaleSshEntry {
  action?: string;
  src?: string[];
  dst?: string[];
  users?: string[];
  checkPeriod?: string;
  recorder?: string[];
}

interface RawTailscaleTestEntry {
  src?: string;
  accept?: string[];
  deny?: string[];
  srcPosture?: string[];
}

interface RawTailscaleNodeAttrEntry {
  target?: string[];
  attr?: string[];
  app?: Record<string, unknown>;
}

interface RawTailscalePolicy {
  groups?: Record<string, string[]>;
  hosts?: Record<string, string>;
  tagOwners?: Record<string, string[]>;
  acls?: RawTailscaleAclEntry[];
  grants?: RawTailscaleGrantEntry[];
  ssh?: RawTailscaleSshEntry[];
  tests?: RawTailscaleTestEntry[];
  autoApprovers?: TailmeshAutoApproversSummary;
  nodeAttrs?: RawTailscaleNodeAttrEntry[];
  postures?: Record<string, string[]>;
  defaultSrcPosture?: string[];
}

export interface ParsedTailscalePolicy {
  groups: Record<string, string[]>;
  hosts: Record<string, string>;
  tagOwners: Record<string, string[]>;
  rules: TailmeshPolicyRuleSummary[];
  sshRules: TailmeshSshRuleSummary[];
  autoApprovers?: TailmeshAutoApproversSummary;
  nodeAttrs: TailmeshNodeAttrSummary[];
  postures: Record<string, string[]>;
  defaultSrcPosture?: string[];
  policyTests: TailmeshPolicyTestCase[];
  warnings: TailmeshPolicyWarning[];
  aclsCount: number;
  grantsCount: number;
}

/**
 * Strips // line comments, /* block comments * /, and trailing commas
 * from HuJSON without corrupting string literals containing // or commas.
 */
export function stripHujson(input: string): string {
  // Pass 1: strip comments outside string literals
  let noComments = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') {
        i++;
      }
      if (i < input.length && input[i] === '\n') {
        noComments += '\n';
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        if (input[i] === '\n') noComments += '\n';
        i++;
      }
      i += 1; // skip closing '/'
      continue;
    }

    noComments += ch;
  }

  // Pass 2: strip trailing commas before } or ] outside string literals
  let out = '';
  inString = false;
  escaped = false;

  for (let i = 0; i < noComments.length; i++) {
    const ch = noComments[i];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < noComments.length && /\s/.test(noComments[j])) {
        j++;
      }
      if (noComments[j] === '}' || noComments[j] === ']') {
        continue; // drop trailing comma
      }
    }

    out += ch;
  }

  return out;
}

function splitAclTargetAndPorts(dstExpr: string): { target: string; ports: string[] } {
  const trimmed = dstExpr.trim();
  // Handle IPv6 with brackets e.g. [fd7a::1]:22 or [fd7a::/64]:*
  if (trimmed.startsWith('[')) {
    const closeBracket = trimmed.indexOf(']');
    if (closeBracket !== -1) {
      const target = trimmed.slice(1, closeBracket);
      const rest = trimmed.slice(closeBracket + 1);
      if (rest.startsWith(':')) {
        return {
          target,
          ports: rest
            .slice(1)
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean),
        };
      }
      return { target, ports: ['*'] };
    }
  }

  // Tailscale tags look like `tag:foo:22,80` (2+ colons if port list present)
  // Other targets look like `100.64.0.20:2049,2375` or `autogroup:member:*` or `group:ops:22`
  if (trimmed.startsWith('tag:') || trimmed.startsWith('group:') || trimmed.startsWith('autogroup:')) {
    const firstColon = trimmed.indexOf(':');
    const secondColon = trimmed.indexOf(':', firstColon + 1);
    if (secondColon !== -1) {
      return {
        target: trimmed.slice(0, secondColon),
        ports: trimmed
          .slice(secondColon + 1)
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean),
      };
    }
    return { target: trimmed, ports: ['*'] };
  }

  // Plain IPv4, CIDR, hostname, or '*' with `:ports`
  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon !== -1 && net.isIP(trimmed) === 0) {
    return {
      target: trimmed.slice(0, lastColon),
      ports: trimmed
        .slice(lastColon + 1)
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean),
    };
  }

  return { target: trimmed, ports: ['*'] };
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return null;
  }
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + parts[3]) >>> 0;
}

/** CIDR membership for IPv4 and IPv6. Returns false for malformed input or family mismatch. */
export function ipInCidr(ip: string, cidr: string): boolean {
  const slash = cidr.lastIndexOf('/');
  if (slash <= 0) return false;
  const netIp = cidr.slice(0, slash);
  const prefix = Number(cidr.slice(slash + 1));
  const family = net.isIP(netIp);
  if (family === 0 || net.isIP(ip) !== family || !Number.isInteger(prefix)) return false;
  if (prefix < 0 || prefix > (family === 4 ? 32 : 128)) return false;
  const type = family === 4 ? 'ipv4' : 'ipv6';
  try {
    const list = new net.BlockList();
    list.addSubnet(netIp, prefix, type);
    return list.check(ip, type);
  } catch {
    return false;
  }
}

export function ipv4InCidr(ip: string, cidr: string): boolean {
  const [netIp, prefixStr] = cidr.split('/');
  if (!netIp || prefixStr === undefined) return false;
  const prefix = Number(prefixStr);
  if (Number.isNaN(prefix) || prefix < 0 || prefix > 32) return false;
  const ipNum = ipv4ToInt(ip);
  const netNum = ipv4ToInt(netIp);
  if (ipNum === null || netNum === null) return false;
  if (prefix === 0) return true;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  return (ipNum & mask) === (netNum & mask);
}

function ownValue<T>(record: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function expandGroupMembers(
  groupName: string,
  groups: Record<string, string[]>,
  visited = new Set<string>(),
): string[] {
  if (visited.has(groupName)) return [];
  visited.add(groupName);
  const members = ownValue(groups, groupName) || [];
  const out: string[] = [];
  for (const m of members) {
    if (m.startsWith('group:')) {
      out.push(...expandGroupMembers(m, groups, visited));
    } else {
      out.push(m);
    }
  }
  return out;
}

function matchesSelector(
  selector: string,
  peer: TailmeshPeer,
  groups: Record<string, string[]>,
  hosts: Record<string, string>,
  otherPeer?: TailmeshPeer,
): boolean {
  const sel = selector.trim();
  if (!sel) return false;
  if (sel === '*') return true;
  if (sel === 'autogroup:tagged') return peer.tags.length > 0;
  if (sel === 'autogroup:member') return peer.tags.length === 0;
  if (sel === 'autogroup:self') {
    return Boolean(
      peer.tags.length === 0 &&
        otherPeer &&
        otherPeer.tags.length === 0 &&
        ((peer.userLogin && otherPeer.userLogin && peer.userLogin === otherPeer.userLogin) ||
          peer.id === otherPeer.id),
    );
  }
  if (sel === 'autogroup:admin') {
    const admins = ownValue(groups, 'group:admin') || ownValue(groups, 'group:admins') || [];
    return Boolean(peer.userLogin && admins.includes(peer.userLogin)) || peer.tags.length === 0;
  }
  if (sel.startsWith('tag:')) {
    return peer.tags.includes(sel);
  }
  if (sel.startsWith('group:')) {
    const members = expandGroupMembers(sel, groups);
    return Boolean(peer.userLogin && members.includes(peer.userLogin));
  }
  if (sel.includes('@')) {
    return peer.userLogin === sel && peer.tags.length === 0;
  }

  const resolved = ownValue(hosts, sel) ?? sel;
  if (typeof resolved !== 'string') return false;
  if (resolved === peer.tailscaleIp || peer.tailscaleIps?.includes(resolved)) {
    return true;
  }
  if (resolved.includes('/')) {
    const peerIps = [peer.tailscaleIp, ...(peer.tailscaleIps || [])].filter((ip): ip is string => Boolean(ip));
    if (peerIps.some((ip) => ipInCidr(ip, resolved))) {
      return true;
    }
    if (peer.approvedRoutes.includes(resolved) || peer.advertisedRoutes.includes(resolved)) {
      return true;
    }
  }
  if (peer.hostName.toLowerCase() === sel.toLowerCase() || peer.nodeId === sel) {
    return true;
  }
  return false;
}

function normalizeGrantIpPorts(ipSpec?: string[]): string[] {
  if (!ipSpec || ipSpec.length === 0) return ['*'];
  return ipSpec
    .map((entry) => {
      const trimmed = entry.trim();
      const protoPrefix = trimmed.match(/^(?:tcp|udp):(.+)$/i);
      return protoPrefix ? protoPrefix[1] : trimmed;
    })
    .filter(Boolean);
}

function formatPortsLabel(ports: string[]): string {
  if (ports.includes('*')) return '*:*';
  const sorted = Array.from(new Set(ports)).sort((a, b) => Number(a) - Number(b));
  return sorted.map((p) => (p.startsWith(':') ? p : `:${p}`)).join(', ');
}

export function parseTailscalePolicyHujson(rawHujson: string): ParsedTailscalePolicy {
  const cleaned = stripHujson(rawHujson);
  const parsed = JSON.parse(cleaned) as RawTailscalePolicy;

  const groups = parsed.groups || {};
  const hosts = parsed.hosts || {};
  const tagOwners = parsed.tagOwners || {};
  const rules: TailmeshPolicyRuleSummary[] = [];
  const warnings: TailmeshPolicyWarning[] = [];

  let ruleIdx = 0;

  for (const acl of parsed.acls || []) {
    if ((acl.action || 'accept').toLowerCase() !== 'accept') continue;
    const src = acl.src || [];
    const rawDsts = acl.dst || [];
    // Group by target selector or preserve rule structure with normalized ports
    const dstTargets: string[] = [];
    const ports: string[] = [];
    for (const d of rawDsts) {
      const split = splitAclTargetAndPorts(d);
      if (!dstTargets.includes(split.target)) dstTargets.push(split.target);
      for (const p of split.ports) {
        if (!ports.includes(p)) ports.push(p);
      }
    }
    rules.push({
      index: ruleIdx++,
      ruleType: 'acl',
      action: 'accept',
      src,
      dst: rawDsts,
      ports: ports.length > 0 ? ports : ['*'],
      ...(acl.proto ? { ipProto: [acl.proto] } : {}),
      ...(acl.srcPosture && acl.srcPosture.length > 0 ? { srcPosture: acl.srcPosture } : {}),
    });
  }

  for (const grant of parsed.grants || []) {
    const src = grant.src || [];
    const dst = grant.dst || [];
    const ports = normalizeGrantIpPorts(grant.ip);
    rules.push({
      index: ruleIdx++,
      ruleType: 'grant',
      action: 'accept',
      src,
      dst,
      ports,
      ...(grant.app && Object.keys(grant.app).length > 0 ? { grantApps: grant.app } : {}),
      ...(grant.srcPosture && grant.srcPosture.length > 0 ? { srcPosture: grant.srcPosture } : {}),
    });
  }

  const sshRules: TailmeshSshRuleSummary[] = (parsed.ssh || []).map((entry, idx) => ({
    index: idx,
    action: entry.action === 'check' ? 'check' : 'accept',
    src: entry.src || [],
    dst: entry.dst || [],
    users: entry.users || [],
    ...(entry.checkPeriod ? { checkPeriod: entry.checkPeriod } : {}),
    ...(entry.recorder ? { recorder: entry.recorder } : {}),
  }));

  const nodeAttrs: TailmeshNodeAttrSummary[] = (parsed.nodeAttrs || []).map((entry) => ({
    target: entry.target || [],
    attr: entry.attr || [],
    ...(entry.app && Object.keys(entry.app).length > 0 ? { app: entry.app } : {}),
  }));

  const postures = parsed.postures || {};
  const policyTests: TailmeshPolicyTestCase[] = (parsed.tests || []).map((t, idx) => ({
    index: idx,
    src: t.src || '*',
    ...(t.accept ? { accept: t.accept } : {}),
    ...(t.deny ? { deny: t.deny } : {}),
    ...(t.srcPosture ? { srcPosture: t.srcPosture } : {}),
  }));

  // Static policy hygiene checks
  for (const [tag, owners] of Object.entries(tagOwners)) {
    if (owners.includes(tag)) {
      warnings.push({
        id: `tag-self-owner:${tag}`,
        severity: 'warn',
        title: `Tag self-ownership on ${tag}`,
        detail: `tagOwners["${tag}"] lists "${tag}" as its own owner, which is invalid or cyclic in Tailscale ACLs.`,
      });
    }
  }

  const referencedTags = new Set<string>();
  for (const rule of rules) {
    for (const s of rule.src) {
      if (s.startsWith('tag:')) referencedTags.add(s);
    }
    for (const d of rule.dst) {
      const { target } = splitAclTargetAndPorts(d);
      if (target.startsWith('tag:')) referencedTags.add(target);
    }
  }

  for (const tag of Object.keys(tagOwners)) {
    if (!referencedTags.has(tag)) {
      warnings.push({
        id: `unused-tag:${tag}`,
        severity: 'info',
        title: `Tag ${tag} has no policy rules`,
        detail: `${tag} is defined in tagOwners but is not referenced in any ACL or grant rule.`,
      });
    }
  }

  for (const rule of rules) {
    if (rule.src.includes('*') && rule.ports.includes('*') && rule.dst.some((d) => d === '*' || d === '*:*')) {
      warnings.push({
        id: `open-wildcard-rule:${rule.index}`,
        severity: 'warn',
        title: 'Overly permissive * -> *:* rule detected',
        detail: `Rule #${rule.index + 1} (${rule.ruleType}) permits all sources to reach all destinations on all ports.`,
      });
    }
  }

  return {
    groups,
    hosts,
    tagOwners,
    rules,
    sshRules,
    ...(parsed.autoApprovers ? { autoApprovers: parsed.autoApprovers } : {}),
    nodeAttrs,
    postures,
    ...(parsed.defaultSrcPosture && parsed.defaultSrcPosture.length > 0
      ? { defaultSrcPosture: parsed.defaultSrcPosture }
      : {}),
    policyTests,
    warnings,
    aclsCount: (parsed.acls || []).length,
    grantsCount: (parsed.grants || []).length,
  };
}

/**
 * Reasons a matching rule may not apply at runtime. The policy file alone cannot
 * tell whether a device satisfies a posture or holds the admin role, so access
 * through such rules is reported as conditional rather than definite.
 */
function ruleConditions(rule: TailmeshPolicyRuleSummary, policy: ParsedTailscalePolicy, srcPeer: TailmeshPeer): string[] {
  const out: string[] = [];
  const posture = rule.srcPosture && rule.srcPosture.length > 0 ? rule.srcPosture : policy.defaultSrcPosture;
  if (posture && posture.length > 0) {
    out.push(`Requires device posture ${posture.join(', ')}`);
  }
  if (
    rule.src.includes('autogroup:admin') &&
    !rule.src.some((s) => s !== 'autogroup:admin' && matchesSelector(s, srcPeer, policy.groups, policy.hosts))
  ) {
    out.push('autogroup:admin membership is inferred; admin roles are not part of the policy file');
  }
  return out;
}

export function evaluateTailscalePolicy(
  policy: ParsedTailscalePolicy | null,
  policySource: TailmeshPolicySummary['source'],
  peers: TailmeshPeer[],
  isolationChecks: TailmeshIsolationSummary[],
): {
  policySummary: TailmeshPolicySummary;
  reachabilityMatrix: { peerIds: string[]; cells: TailmeshReachabilityCell[][] };
  policyEdges: TailmeshEdge[];
} {
  const warnings: TailmeshPolicyWarning[] = [...(policy?.warnings || [])];

  if (policy) {
    const referencedTags = new Set<string>();
    for (const r of policy.rules) {
      for (const s of r.src) if (s.startsWith('tag:')) referencedTags.add(s);
      for (const d of r.dst) {
        const { target } = splitAclTargetAndPorts(d);
        if (target.startsWith('tag:')) referencedTags.add(target);
      }
    }

    for (const peer of peers) {
      for (const tag of peer.tags) {
        if (!(tag in policy.tagOwners)) {
          warnings.push({
            id: `peer-missing-tagowner:${peer.id}:${tag}`,
            severity: 'warn',
            title: `Peer ${peer.hostName} uses undeclared tag ${tag}`,
            detail: `Live peer "${peer.hostName}" carries ${tag}, which is missing from tagOwners.`,
          });
        }
        if (!referencedTags.has(tag)) {
          warnings.push({
            id: `peer-unreferenced-tag:${peer.id}:${tag}`,
            severity: 'warn',
            title: `Tagged node ${peer.hostName} (${tag}) missing from ACL/grant rules`,
            detail: `Peer "${peer.hostName}" carries ${tag}, which is not matched by any ACL or grant rule.`,
          });
        }
      }
    }
  }

  const peerIds = peers.map((p) => p.id);
  const cells: TailmeshReachabilityCell[][] = [];
  const policyEdges: TailmeshEdge[] = [];

  for (let i = 0; i < peers.length; i++) {
    const srcPeer = peers[i];
    const row: TailmeshReachabilityCell[] = [];

    for (let j = 0; j < peers.length; j++) {
      const dstPeer = peers[j];
      const cellIsolation = isolationChecks.filter(
        (chk) =>
          srcPeer.nodeId &&
          chk.fromNodeId === srcPeer.nodeId &&
          (chk.targetHost === dstPeer.tailscaleIp ||
            dstPeer.tailscaleIps?.includes(chk.targetHost) ||
            dstPeer.advertisedRoutes.some((cidr) => ipInCidr(chk.targetHost, cidr))),
      );

      if (srcPeer.id === dstPeer.id) {
        row.push({
          srcPeerId: srcPeer.id,
          dstPeerId: dstPeer.id,
          access: 'self',
          ports: [],
          ruleTypes: [],
          matchingRules: [],
          isolationChecks: cellIsolation,
        });
        continue;
      }

      if (!policy) {
        row.push({
          srcPeerId: srcPeer.id,
          dstPeerId: dstPeer.id,
          access: 'unknown',
          ports: [],
          ruleTypes: [],
          matchingRules: [],
          isolationChecks: cellIsolation,
        });
        continue;
      }

      const matchingRules: TailmeshPolicyRuleSummary[] = [];
      const grantedPorts = new Set<string>();
      const ruleTypes = new Set<'acl' | 'grant'>();
      const conditionNotes = new Set<string>();
      let hasUnconditionalRule = false;

      for (const rule of policy.rules) {
        const srcMatch = rule.src.some((s) =>
          matchesSelector(s, srcPeer, policy.groups, policy.hosts, dstPeer),
        );
        if (!srcMatch) continue;

        let ruleMatchedDst = false;
        if (rule.ruleType === 'acl') {
          for (const rawDst of rule.dst) {
            const { target, ports } = splitAclTargetAndPorts(rawDst);
            if (matchesSelector(target, dstPeer, policy.groups, policy.hosts, srcPeer)) {
              ruleMatchedDst = true;
              for (const p of ports) grantedPorts.add(p);
            }
          }
        } else {
          if (
            rule.dst.some((target) =>
              matchesSelector(target, dstPeer, policy.groups, policy.hosts, srcPeer),
            )
          ) {
            ruleMatchedDst = true;
            for (const p of rule.ports) grantedPorts.add(p);
          }
        }

        if (ruleMatchedDst) {
          matchingRules.push(rule);
          ruleTypes.add(rule.ruleType);
          const reasons = ruleConditions(rule, policy, srcPeer);
          if (reasons.length > 0) {
            for (const r of reasons) conditionNotes.add(r);
          } else {
            hasUnconditionalRule = true;
          }
        }
      }

      const portsList = Array.from(grantedPorts);
      const fullAccess = portsList.includes('*');
      const access: TailmeshReachabilityCell['access'] =
        matchingRules.length === 0 ? 'denied' : fullAccess ? 'full' : 'scoped';
      const conditional = matchingRules.length > 0 && !hasUnconditionalRule;

      row.push({
        srcPeerId: srcPeer.id,
        dstPeerId: dstPeer.id,
        access,
        ports: portsList,
        ruleTypes: Array.from(ruleTypes),
        matchingRules,
        isolationChecks: cellIsolation,
        ...(conditional ? { conditional: true } : {}),
        ...(conditionNotes.size > 0 ? { conditions: Array.from(conditionNotes) } : {}),
      });

      if (matchingRules.length > 0) {
        policyEdges.push({
          id: `policy:${srcPeer.id}->${dstPeer.id}`,
          sourcePeerId: srcPeer.id,
          targetPeerId: dstPeer.id,
          kind: 'policy',
          connectionType: dstPeer.connectionType !== 'self' ? dstPeer.connectionType : srcPeer.connectionType,
          ports: portsList,
          ruleType: ruleTypes.has('grant') ? 'grant' : 'acl',
          fullAccess,
          allowed: true,
          ...(conditional ? { conditional: true } : {}),
          latencyMs: dstPeer.latencyMs ?? srcPeer.latencyMs,
          relay: dstPeer.relay ?? srcPeer.relay,
          label: formatPortsLabel(portsList),
        });
      }
    }
    cells.push(row);
  }

  const allTags = Array.from(
    new Set([
      ...Object.keys(policy?.tagOwners || {}),
      ...peers.flatMap((p) => p.tags),
    ]),
  );

  return {
    policySummary: {
      loaded: Boolean(policy),
      source: policySource,
      groupsCount: Object.keys(policy?.groups || {}).length,
      hostsCount: Object.keys(policy?.hosts || {}).length,
      tagOwnersCount: Object.keys(policy?.tagOwners || {}).length,
      aclsCount: policy?.aclsCount || 0,
      grantsCount: policy?.grantsCount || 0,
      sshCount: policy?.sshRules.length || 0,
      testsCount: policy?.policyTests.length || 0,
      tags: allTags,
      tagOwners: policy?.tagOwners || {},
      groups: policy?.groups || {},
      hosts: policy?.hosts || {},
      rules: policy?.rules || [],
      sshRules: policy?.sshRules || [],
      autoApprovers: policy?.autoApprovers,
      nodeAttrs: policy?.nodeAttrs || [],
      postures: policy?.postures || {},
      policyTests: policy?.policyTests || [],
      warnings,
    },
    reachabilityMatrix: {
      peerIds,
      cells,
    },
    policyEdges,
  };
}
