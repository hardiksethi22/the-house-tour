import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { AuditFinding, HomelabConfig } from '../../../shared/types.js';
import { OCI_PARAM_RE, resolveSafeConfigFilePath } from '../../validation.js';

const execFileAsync = promisify(execFile);

const ExternalFindingSchema = z.object({
  id: z.string().min(1),
  nodeId: z.string().optional(),
  nodeLabel: z.string().min(1).default('Cloud Control Plane'),
  severity: z.enum(['crit', 'warn', 'pass', 'info']),
  title: z.string().min(1),
  summary: z.string().min(1),
  evidence: z.string().optional(),
  remediation: z
    .object({
      explanation: z.string().min(1),
      commands: z.array(z.string()).optional(),
      verifyCommand: z.string().optional(),
    })
    .optional(),
});

const ExternalReportSchema = z.union([
  z.array(ExternalFindingSchema),
  z.object({ findings: z.array(ExternalFindingSchema) }),
]);

export function parseExternalJsonReport(rawJson: string, checkedAt: string): AuditFinding[] {
  const parsed = JSON.parse(rawJson) as unknown;
  const validated = ExternalReportSchema.parse(parsed);
  const items = Array.isArray(validated) ? validated : validated.findings;

  return items.map((item) => ({
    id: `ext:${item.id}`,
    nodeId: item.nodeId || 'cloud-control-plane',
    nodeLabel: item.nodeLabel,
    category: 'cloud',
    layer: 'cloud-edge',
    severity: item.severity,
    title: item.title,
    summary: item.summary,
    evidence: item.evidence,
    remediation: item.remediation,
    checkedAt,
  }));
}

interface OciSecurityRule {
  source?: string;
  protocol?: string;
  'tcp-options'?: {
    'destination-port-range'?: { min?: number; max?: number };
  };
  'icmp-options'?: { type?: number; code?: number };
  description?: string;
}

interface OciSecurityList {
  id?: string;
  'display-name'?: string;
  'ingress-security-rules'?: OciSecurityRule[];
}

/** Any-source CIDRs: the whole IPv4 or IPv6 internet. */
const PUBLIC_SOURCES = new Set(['0.0.0.0/0', '::/0']);

export function evaluateOciSecurityLists(rawJson: string, checkedAt: string): AuditFinding[] {
  const parsed = JSON.parse(rawJson) as { data?: OciSecurityList[] };
  const lists = Array.isArray(parsed.data) ? parsed.data : [];
  const findings: AuditFinding[] = [];

  for (const sl of lists) {
    const slName = sl['display-name'] || sl.id || 'security-list';
    const rules = sl['ingress-security-rules'] || [];
    const publicRules = rules.filter((r) => PUBLIC_SOURCES.has(String(r.source ?? '').trim()));
    // A list open on both IPv4 and IPv6 yields one finding per issue.
    const seen = new Set<string>();
    const push = (finding: AuditFinding) => {
      if (seen.has(finding.id)) return;
      seen.add(finding.id);
      findings.push(finding);
    };

    for (const rule of publicRules) {
      const source = String(rule.source).trim();
      const proto = String(rule.protocol || '').toLowerCase();
      const tcpMin = rule['tcp-options']?.['destination-port-range']?.min;
      const tcpMax = rule['tcp-options']?.['destination-port-range']?.max;
      const icmpType = rule['icmp-options']?.type;
      const icmpCode = rule['icmp-options']?.code;

      if (proto === 'all') {
        push({
          id: `oci:seclist:${sl.id || slName}:all-open`,
          nodeId: 'cloud-control-plane',
          nodeLabel: 'Cloud Control Plane',
          category: 'cloud',
          layer: 'cloud-edge',
          severity: 'crit',
          title: `OCI Security List "${slName}" allows all protocols from ${source}`,
          summary: `Ingress rule permits ${source} on all protocols into VCN.`,
          evidence: JSON.stringify({ securityListId: sl.id, rule }, null, 2),
          remediation: {
            explanation: `Remove the ${source} all-protocol ingress rule in OCI Console / Terraform and allow only 80/443.`,
          },
          checkedAt,
        });
      } else if (
        proto === '6' &&
        ((tcpMin !== undefined && tcpMax !== undefined && tcpMin <= 22 && tcpMax >= 22) ||
          (tcpMin === undefined && tcpMax === undefined))
      ) {
        push({
          id: `oci:seclist:${sl.id || slName}:ssh-open`,
          nodeId: 'cloud-control-plane',
          nodeLabel: 'Cloud Control Plane',
          category: 'cloud',
          layer: 'cloud-edge',
          severity: 'crit',
          title: `OCI Security List "${slName}" exposes TCP/22 to ${source}`,
          summary: 'Public internet ingress to SSH port 22 is open in VCN Security List.',
          evidence: JSON.stringify({ securityListId: sl.id, rule }, null, 2),
          remediation: {
            explanation: `Remove ${source} TCP/22 ingress from the VCN Security List and connect exclusively over Tailscale.`,
          },
          checkedAt,
        });
      } else if (proto === '1' && icmpType === 3 && icmpCode === 4) {
        push({
          id: `oci:seclist:${sl.id || slName}:icmp-pmtud`,
          nodeId: 'cloud-control-plane',
          nodeLabel: 'Cloud Control Plane',
          category: 'cloud',
          layer: 'cloud-edge',
          severity: 'info',
          title: `OCI Security List "${slName}" permits ICMP Type 3 Code 4 (PMTUD)`,
          summary: 'Standard Path MTU Discovery ingress rule (0.0.0.0/0 ICMP 3:4); safe and recommended for WireGuard/Tailscale.',
          evidence: JSON.stringify({ securityListId: sl.id, rule }, null, 2),
          checkedAt,
        });
      }
    }

    if (
      !findings.some(
        (f) => f.id.startsWith(`oci:seclist:${sl.id || slName}:`) && f.severity === 'crit',
      )
    ) {
      findings.push({
        id: `oci:seclist:${sl.id || slName}:scoped`,
        nodeId: 'cloud-control-plane',
        nodeLabel: 'Cloud Control Plane',
        category: 'cloud',
        layer: 'cloud-edge',
        severity: 'pass',
        title: `OCI Security List "${slName}" blocks public SSH & unrestricted ingress`,
        summary: `Inspected ${rules.length} ingress rule(s); no internet-wide (0.0.0.0/0 or ::/0) TCP/22 or all-protocol exposure.`,
        checkedAt,
      });
    }
  }

  return findings;
}

export async function runExternalProviderChecks(config: HomelabConfig): Promise<AuditFinding[]> {
  const checkedAt = new Date().toISOString();
  const findings: AuditFinding[] = [];
  const ext = config.securityAudit?.externalProviders;
  if (!ext) return findings;

  // 1. Provider-agnostic local JSON report file
  if (ext.jsonReportPath) {
    try {
      const safePath = resolveSafeConfigFilePath(ext.jsonReportPath);
      const raw = fs.readFileSync(safePath, 'utf8');
      findings.push(...parseExternalJsonReport(raw, checkedAt));
    } catch (err) {
      findings.push({
        id: 'ext:json-report:error',
        nodeId: 'cloud-control-plane',
        nodeLabel: 'Cloud Control Plane',
        category: 'cloud',
        layer: 'cloud-edge',
        severity: 'warn',
        title: 'External audit JSON report failed validation',
        summary: err instanceof Error ? err.message : String(err),
        checkedAt,
      });
    }
  }

  // 2. Optional read-only OCI CLI inspection (only if explicitly enabled AND CLI binary present)
  if (ext.oci?.enabled) {
    try {
      await execFileAsync('oci', ['--version'], { timeout: 2500 });
    } catch {
      // Skip cleanly without error if OCI CLI is missing in the container
      return findings;
    }

    const argsBase: string[] = [];
    if (ext.oci.region && OCI_PARAM_RE.test(ext.oci.region)) {
      argsBase.push('--region', ext.oci.region);
    }
    if (ext.oci.compartmentId && OCI_PARAM_RE.test(ext.oci.compartmentId)) {
      argsBase.push('--compartment-id', ext.oci.compartmentId);
    }

    try {
      const { stdout } = await execFileAsync(
        'oci',
        ['network', 'security-list', 'list', ...argsBase, '--output', 'json'],
        { timeout: 6000 },
      );
      findings.push(...evaluateOciSecurityLists(stdout, checkedAt));
    } catch {
      // Skip cleanly on CLI auth/network unavailability
    }

    if (ext.oci.compartmentId && OCI_PARAM_RE.test(ext.oci.compartmentId)) {
      try {
        const { stdout } = await execFileAsync(
          'oci',
          ['os', 'bucket', 'list', ...argsBase, '--fields', 'approximateCount', '--output', 'json'],
          { timeout: 6000 },
        );
        const parsed = JSON.parse(stdout) as { data?: Array<{ name?: string; 'public-access-type'?: string }> };
        for (const bucket of parsed.data || []) {
          const access = bucket['public-access-type'] || 'NoPublicAccess';
          findings.push({
            id: `oci:bucket:${bucket.name || 'unknown'}`,
            nodeId: 'cloud-control-plane',
            nodeLabel: 'Cloud Control Plane',
            category: 'cloud',
            layer: 'cloud-edge',
            severity: access === 'NoPublicAccess' ? 'pass' : 'crit',
            title:
              access === 'NoPublicAccess'
                ? `OCI Bucket "${bucket.name}" enforces NoPublicAccess`
                : `OCI Bucket "${bucket.name}" allows public access (${access})`,
            summary: `Bucket public-access-type: ${access}`,
            checkedAt,
          });
        }
      } catch {
        // Skip cleanly
      }
    }
  }

  return findings;
}
