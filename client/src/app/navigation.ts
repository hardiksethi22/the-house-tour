/** Workspace pages, addressed by the URL hash (`#overview`, `#tailmesh`, ...). */
export type NavPage =
  | 'overview'
  | 'apps'
  | 'flows'
  | 'tailmesh'
  | 'audit'
  | 'servers'
  | 'files'
  | 'terminals';

const VALID_PAGES = new Set<NavPage>([
  'overview',
  'apps',
  'flows',
  'tailmesh',
  'audit',
  'servers',
  'files',
  'terminals',
]);

export function parsePageFromHash(): NavPage {
  const raw = window.location.hash.replace(/^#\/?/, '').trim() as NavPage;
  return VALID_PAGES.has(raw) ? raw : 'overview';
}

/** Desktop page headings, also used for the document title. */
export const PAGE_TITLES: Record<NavPage, string> = {
  overview: 'Cluster Overview',
  apps: 'Apps & Services',
  flows: 'Topology & Data Flows',
  tailmesh: 'Tailmesh Topology & ACLs',
  audit: 'Security Posture & Audit',
  servers: 'Servers, Disks & Containers',
  files: 'Filesystem Explorer',
  terminals: 'Interactive Terminals & Logs',
};

/** Shorter headings for the narrow mobile top bar. */
export const MOBILE_PAGE_TITLES: Record<NavPage, string> = {
  overview: 'Overview',
  apps: 'Apps & Services',
  flows: 'Data Flows',
  tailmesh: 'Tailmesh',
  audit: 'Security Audit',
  servers: 'Nodes & Disks',
  files: 'Files',
  terminals: 'Terminals',
};
