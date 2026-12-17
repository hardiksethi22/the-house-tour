export interface DesiredAclSpec {
  src: string;
  dst: string;
  /** Port tokens such as "22" or "8000-8010". */
  ports: string[];
  comment?: string;
}

export interface AclMergeChange {
  kind: 'acl' | 'grant';
  src: string;
  dst: string;
  ports: string[];
  comment?: string;
}

export interface AclMergeResult {
  // Parsed Tailscale policy documents are free-form JSON.
  updatedPolicy: Record<string, unknown>;
  changed: boolean;
  added: AclMergeChange[];
  skipped: Array<Pick<AclMergeChange, 'src' | 'dst' | 'ports'>>;
}

export function stripHujsonComments(input: string): string;
export function mergeTailscaleAclPolicy(
  policy: Record<string, unknown> | null | undefined,
  desiredSpecs: DesiredAclSpec[],
): AclMergeResult;
