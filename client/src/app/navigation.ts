/** Workspace pages, addressed by the URL hash (`#overview`, `#tailmesh`, ...). */
export type NavPage =
  | 'overview'
  | 'apps'
  | 'flows'
  | 'tailmesh'
  | 'audit'
  | 'servers'
  | 'jobs'
  | 'files'
  | 'terminals';

const VALID_PAGES = new Set<NavPage>([
  'overview',
  'apps',
  'flows',
  'tailmesh',
  'audit',
  'servers',
  'jobs',
  'files',
  'terminals',
]);

export function parsePageFromHash(): NavPage {
  const raw = window.location.hash.replace(/^#\/?/, '').trim() as NavPage;
  return VALID_PAGES.has(raw) ? raw : 'overview';
}

/** Desktop page headings, also used for the document title. */
export const PAGE_TITLES: Record<NavPage, string> = {
  overview: 'Overview',
  apps: 'Apps',
  flows: 'Flows',
  tailmesh: 'Tailmesh',
  audit: 'Security Audit',
  servers: 'Nodes & Disks',
  jobs: 'Jobs',
  files: 'Files',
  terminals: 'Terminals & Logs',
};

/** Shorter headings for the narrow mobile top bar. */
export const MOBILE_PAGE_TITLES: Record<NavPage, string> = {
  overview: 'Overview',
  apps: 'Apps',
  flows: 'Flows',
  tailmesh: 'Tailmesh',
  audit: 'Audit',
  servers: 'Nodes',
  jobs: 'Jobs',
  files: 'Files',
  terminals: 'Terminals',
};
