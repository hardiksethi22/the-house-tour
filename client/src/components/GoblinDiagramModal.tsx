import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Cloud,
  Cpu,
  ExternalLink,
  HardDrive,
  Maximize2,
  Minus,
  Network,
  Plus,
  Router,
  Server,
  Shield,
  Sparkles,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type {
  AppHealthStatus,
  ContainerInfo,
  HostTelemetry,
  SanitizedHomelabConfig,
} from '../../../shared/types';
import { formatGbUsage, normalizeDisplayMountPath } from '../utils/format';
import { formatPercent } from '../utils/hostMetrics';
import { usePrivacy } from '../utils/privacy';

interface GoblinDiagramModalProps {
  open: boolean;
  onClose: () => void;
  config: SanitizedHomelabConfig;
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  appHealth: Record<string, AppHealthStatus>;
}

const VLANS = [
  { tag: 'VLAN 10', name: 'MGMT', subnet: '10.20.10.0/24', color: '#e3b341', note: 'switch, AP, hypervisor · only from HOME and VPN' },
  { tag: 'VLAN 20', name: 'HOME', subnet: '10.20.20.0/24', color: '#58a6ff', note: 'trusted clients · may reach SERVERS' },
  { tag: 'VLAN 30', name: 'SERVERS', subnet: '10.20.30.0/24', color: '#f0883e', note: 'self-hosted apps · no access to HOME or MGMT' },
  { tag: 'VLAN 40', name: 'IoT', subnet: '10.20.40.0/24', color: '#3fb950', note: 'no internet · Home Assistant may reach in' },
  { tag: 'VLAN 50', name: 'GUEST', subnet: '10.20.50.0/24', color: '#bc8cff', note: 'internet only · client isolation' },
  { tag: 'Tailscale', name: 'VPN', subnet: '100.64.0.0/10', color: '#39c5cf', note: 'subnet router on pfSense · HOME-like access' },
  { tag: 'PPPoE', name: 'WAN', subnet: 'public IPv4 + /56 IPv6', color: '#f85149', note: 'untrusted · ONT in bridge mode' },
];

const SWITCH_PORTS = [
  { port: '1', target: 'pfSense', dots: ['#e3b341', '#58a6ff', '#f0883e', '#3fb950', '#bc8cff'] },
  { port: '2', target: 'pfSense', dots: ['#e3b341', '#58a6ff', '#f0883e', '#3fb950', '#bc8cff'] },
  { port: '3', target: 'atlas', dots: ['#58a6ff'] },
  { port: '4', target: 'work dock', dots: ['#58a6ff'] },
  { port: '5', target: 'PiKVM', dots: ['#e3b341'] },
  { port: '6', target: 'SLZB-06', dots: ['#3fb950'] },
  { port: '7', target: 'AP', dots: ['#e3b341', '#58a6ff', '#3fb950', '#bc8cff'] },
  { port: '8', target: 'rescue', dots: ['#e3b341'] },
  { port: 'SFP+1', target: 'hydra', dots: ['#e3b341', '#58a6ff', '#f0883e', '#3fb950'] },
  { port: 'SFP+2', target: 'vault', dots: ['#f0883e'] },
];

const LXC_GROUPS = [
  {
    title: 'EDGE',
    items: [
      { name: 'Edge', sub: 'reverse proxy · SSO', badge: 'CT 200', ip: '.200' },
      { name: 'Caddy', sub: 'reverse proxy', fqdn: 'auth.redacted.com' },
      { name: 'Authelia', sub: 'SSO + 2FA', fqdn: 'start.redacted.com' },
    ],
  },
  {
    title: 'MONITORING',
    items: [
      { name: 'Uptime Kuma', sub: 'status + alerts', badge: 'CT 201', fqdn: 'status.redacted.com' },
      { name: 'Grafana + InfluxDB', sub: 'metrics', badge: 'CT 202', fqdn: 'grafana.redacted.com' },
    ],
  },
  {
    title: 'MEDIA',
    items: [
      { name: 'Plex', sub: 'Quick Sync transcoding', badge: 'CT 210', fqdn: 'plex.redacted.com' },
      { name: '*arr stack', sub: 'Sonarr · Radarr · Prowlarr · Overseerr', badge: 'CT 211', ip: '.211' },
      { name: 'Audiobookshelf', sub: 'audiobooks + podcasts', badge: 'CT 212', fqdn: 'books.redacted.com' },
      { name: 'Immich', sub: 'photo backup from phones', badge: 'CT 213', fqdn: 'photos.redacted.com' },
    ],
  },
  {
    title: 'PERSONAL CLOUD',
    items: [
      { name: 'Nextcloud', sub: 'files + calendar', badge: 'CT 220', fqdn: 'cloud.redacted.com' },
      { name: 'Vaultwarden', sub: 'passwords', badge: 'CT 221', fqdn: 'vault.redacted.com' },
      { name: 'Paperless-ngx', sub: 'scanned letters', badge: 'CT 222', fqdn: 'docs.redacted.com', lan: true },
      { name: 'Mealie', sub: 'recipes + meal plan', badge: 'CT 223', fqdn: 'food.redacted.com', lan: true },
    ],
  },
  {
    title: 'DEV',
    items: [
      { name: 'Gitea', sub: 'git + Actions', badge: 'CT 230', fqdn: 'git.redacted.com' },
      { name: 'Gitea runner', sub: 'CI jobs in Docker', badge: 'CT 231', fqdn: 'runner.internal' },
    ],
  },
];

const ClassicGoblinBlueprint: React.FC = () => {
  return (
    <div className="relative h-[1080px] w-[1720px] select-none text-[#e6edf3]">
      {/* Orthogonal SVG Wires & Flow Arcs */}
      <svg
        className="pointer-events-none absolute inset-0 h-full w-full"
        viewBox="0 0 1720 1080"
        fill="none"
      >
        {/* Internet -> ONT (tunnel dotted) */}
        <path d="M 990 105 L 990 155" stroke="#8b949e" strokeWidth="2" strokeDasharray="4 4" />
        {/* ONT -> pfSense (1G PPPoE) */}
        <path d="M 990 232 L 990 278" stroke="#f85149" strokeWidth="2.5" />
        <rect x="965" y="246" width="50" height="16" rx="4" fill="#0d1117" />
        <text x="990" y="257" textAnchor="middle" fill="#f85149" fontSize="10" fontFamily="monospace">
          PPPoE
        </text>

        {/* pfSense -> core-sw (LACP 2x2.5G) */}
        <path d="M 984 448 L 984 504" stroke="#e3b341" strokeWidth="2.5" />
        <path d="M 996 448 L 996 504" stroke="#e3b341" strokeWidth="2.5" />
        <ellipse cx="990" cy="476" rx="11" ry="6" fill="#0d1117" stroke="#e3b341" strokeWidth="1.5" />
        <text x="1046" y="479" fill="#e3b341" fontSize="10" fontFamily="monospace">
          LACP · 2 × 2.5G
        </text>

        {/* core-sw -> Access Row bus */}
        <path d="M 990 584 L 990 612" stroke="#8b949e" strokeWidth="2" />
        <path d="M 465 612 L 1545 612" stroke="#58a6ff" strokeWidth="2" />
        {/* Drops to EAP670, atlas, work dock, PiKVM, SLZB-06 */}
        <path d="M 465 612 L 465 640" stroke="#e3b341" strokeWidth="2.5" />
        <text x="488" y="629" fill="#e3b341" fontSize="9.5" fontFamily="monospace">PoE+ 2.5G</text>
        <path d="M 735 612 L 735 640" stroke="#58a6ff" strokeWidth="2.5" />
        <path d="M 990 612 L 990 640" stroke="#58a6ff" strokeWidth="1.8" />
        <path d="M 1245 612 L 1245 640" stroke="#e3b341" strokeWidth="1.8" />
        <path d="M 1545 612 L 1545 640" stroke="#3fb950" strokeWidth="1.2" />
        <text x="1564" y="629" fill="#3fb950" fontSize="9.5" fontFamily="monospace">PoE 100M</text>

        {/* core-sw SFP+1 (10G) -> hydra & SFP+2 (10G) -> vault */}
        <path d="M 1190 584 L 1190 780" stroke="#f0883e" strokeWidth="4" />
        <text x="1205" y="766" fill="#f0883e" fontSize="10" fontFamily="monospace">10G</text>
        <path d="M 1215 584 L 1215 604 L 350 604 L 350 780" stroke="#f0883e" strokeWidth="4" />
        <text x="366" y="766" fill="#f0883e" fontSize="10" fontFamily="monospace">10G</text>

        {/* PiKVM -> hydra console */}
        <path d="M 1280 718 L 1280 780" stroke="#39c5cf" strokeWidth="1.5" strokeDasharray="4 4" />
        <text x="1340" y="756" fill="#39c5cf" fontSize="9.5" fontFamily="monospace">HDMI + USB console</text>

        {/* Internet -> Edge CT 200 (443/tcp) */}
        <path d="M 1068 65 L 1660 65 L 1660 830 L 1280 830" stroke="#8b949e" strokeWidth="1.5" strokeDasharray="3 5" />
        <text x="1615" y="455" fill="#8b949e" fontSize="10" fontFamily="monospace">443/tcp</text>

        {/* Immich -> vault volume1 (photos) */}
        <path d="M 1340 990 L 660 990 L 660 915" stroke="#3fb950" strokeWidth="1.5" strokeDasharray="3 5" />
        <text x="860" y="982" fill="#3fb950" fontSize="10" fontFamily="monospace">photos → NFS</text>

        {/* UPS -> vault & hydra (power lines) */}
        <path d="M 885 1030 L 490 1030 L 490 968" stroke="#e3b341" strokeWidth="1.8" />
        <text x="650" y="1022" fill="#e3b341" fontSize="9.5" fontFamily="monospace">outlet 1</text>
        <path d="M 1065 1030 L 1140 1030 L 1140 968" stroke="#e3b341" strokeWidth="1.8" />
        <text x="1088" y="1022" fill="#e3b341" fontSize="9.5" fontFamily="monospace">outlet 2</text>
      </svg>

      {/* Left Column: Title + VLANs + Legend */}
      <div className="absolute left-6 top-6 w-[280px] space-y-3">
        <div>
          <h3 className="text-2xl font-bold tracking-tight text-white">Homelab</h3>
          <p className="text-xs text-[#8b949e]">Example lab · Goblinmine/homelab-diagram</p>
        </div>

        <div className="rounded-xl border border-[#30363d] bg-[#131822] p-3">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#8b949e]">
            Networks
          </div>
          <div className="space-y-1.5">
            {VLANS.map((v) => (
              <div key={v.tag} className="border-b border-[#21262d] pb-1.5 last:border-0 last:pb-0">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold"
                      style={{ backgroundColor: `${v.color}22`, color: v.color, border: `1px solid ${v.color}55` }}
                    >
                      {v.tag}
                    </span>
                    <span className="font-semibold text-white">{v.name}</span>
                  </div>
                  <span className="font-mono text-[10px] text-[#8b949e]">{v.subnet}</span>
                </div>
                <p className="mt-0.5 text-[9.5px] text-[#8b949e]">{v.note}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-[#30363d] bg-[#131822] p-3 text-[10px] text-[#8b949e] space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#8b949e] mb-1">
            Legend
          </div>
          <div className="flex items-center justify-between">
            <span>802.1Q trunk / access</span>
            <span className="font-mono text-[#e3b341]">━━ / ──</span>
          </div>
          <div className="flex items-center justify-between">
            <span>LACP bond / console</span>
            <span className="font-mono text-[#39c5cf]">══ / - -</span>
          </div>
          <div className="flex items-center justify-between">
            <span>Link speeds</span>
            <span className="font-mono">
              <span className="text-[#f0883e]">10G</span> · <span className="text-[#58a6ff]">2.5G</span> · 1G ·{' '}
              <span className="text-[#3fb950]">100M</span>
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>UPS power / flow</span>
            <span className="font-mono text-[#e3b341]">── / · · ·</span>
          </div>
        </div>
      </div>

      {/* Top Center: Internet -> ONT -> pfSense -> core-sw */}
      <div className="absolute left-[885px] top-6 w-[210px] rounded-full border border-[#30363d] bg-[#161b22] px-4 py-3 text-center shadow-lg">
        <div className="flex items-center justify-center gap-1.5 text-sm font-semibold text-white">
          <Cloud className="w-4 h-4 text-[#8b949e]" /> Internet
        </div>
        <p className="text-[10px] text-[#8b949e]">FTTH · dynamic IPv4</p>
        <p className="mt-0.5 font-mono text-[10px] text-[#58a6ff]">↓ 1 Gbit/s · ↑ 500 Mbit/s</p>
      </div>

      <div className="absolute left-[875px] top-[155px] w-[230px] rounded-xl border border-[#f85149]/50 bg-[#131822] p-2.5 shadow-lg">
        <div className="flex items-center justify-between text-xs font-semibold text-white">
          <span>ONT · fibre modem</span>
          <span className="font-mono text-[10px] text-[#8b949e]">PON · LAN</span>
        </div>
        <p className="text-[10.5px] text-[#8b949e]">Nokia G-010G-Q · bridge mode</p>
      </div>

      <div className="absolute left-[750px] top-[278px] w-[480px] rounded-xl border border-[#e3b341]/55 bg-[#131822] p-3 shadow-xl">
        <div className="flex items-center justify-between gap-2 border-b border-[#21262d] pb-2">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#e3b341]" />
            <div>
              <div className="text-xs font-bold text-white">pfSense · router/firewall</div>
              <div className="font-mono text-[10px] text-[#8b949e]">
                Protectli VP2420 · 10.20.10.1 · gw.internal
              </div>
            </div>
          </div>
          <div className="flex gap-1 font-mono text-[9.5px]">
            {['WAN', 'LAN', 'LAN2', 'OPT2'].map((p) => (
              <span key={p} className="rounded border border-[#30363d] bg-[#0d1117] px-1.5 py-0.5 text-[#c9d1d9]">
                {p}
              </span>
            ))}
          </div>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2.5 text-[10px]">
          <div className="space-y-1">
            <div className="font-semibold uppercase tracking-wider text-[#8b949e]">Hardware</div>
            <div className="rounded bg-[#0d1117] px-2 py-1">Celeron J6412 · 4C fanless</div>
            <div className="rounded bg-[#0d1117] px-2 py-1">16 GB DDR4 · WD SN530 256 GB</div>
            <div className="rounded bg-[#0d1117] px-2 py-1">4× 2.5G Intel i225</div>
          </div>
          <div className="space-y-1">
            <div className="font-semibold uppercase tracking-wider text-[#8b949e]">Services</div>
            <div className="grid grid-cols-2 gap-1">
              {['Unbound', 'Kea DHCP', 'Tailscale', 'ntopng', 'pfBlockerNG'].map((svc) => (
                <span key={svc} className="rounded bg-[#0d1117] px-1.5 py-1 truncate text-[#c9d1d9]">
                  {svc}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* core-sw Switch with colored VLAN ports */}
      <div className="absolute left-[680px] top-[504px] w-[620px] rounded-xl border border-[#58a6ff]/55 bg-[#131822] p-2.5 shadow-xl">
        <div className="flex items-center justify-between text-xs mb-2">
          <div className="flex items-center gap-2">
            <Router className="w-4 h-4 text-[#58a6ff]" />
            <span className="font-bold text-white">core-sw · switch</span>
            <span className="text-[10.5px] text-[#8b949e]">TP-Link SG3210XHP-M2 · 8× 2.5G PoE+</span>
          </div>
          <span className="font-mono text-[10px] text-[#8b949e]">10.20.10.2</span>
        </div>
        <div className="grid grid-cols-10 gap-1">
          {SWITCH_PORTS.map((sp) => (
            <div
              key={sp.port}
              className="rounded border border-[#30363d] bg-[#0d1117] px-1 py-1 text-center"
            >
              <div className="font-mono text-[9.5px] font-semibold text-white">{sp.port}</div>
              <div className="my-0.5 flex justify-center gap-0.5">
                {sp.dots.map((c, i) => (
                  <span key={i} className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: c }} />
                ))}
              </div>
              <div className="truncate text-[8.5px] text-[#8b949e]">{sp.target}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Access Devices Row */}
      <div className="absolute left-[360px] top-[640px] w-[210px] rounded-xl border border-[#e3b341]/45 bg-[#131822] p-2.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
          <Wifi className="w-3.5 h-3.5 text-[#e3b341]" /> EAP670 · access point
        </div>
        <div className="font-mono text-[10px] text-[#8b949e]">10.20.10.3 · Wi-Fi 6</div>
        <div className="mt-1 flex gap-1.5 text-[9.5px] font-mono">
          <span className="text-[#58a6ff]">Home</span>
          <span className="text-[#3fb950]">IoT</span>
          <span className="text-[#bc8cff]">Guest</span>
        </div>
      </div>

      <div className="absolute left-[635px] top-[640px] w-[200px] rounded-xl border border-[#58a6ff]/45 bg-[#131822] p-2.5">
        <div className="text-xs font-semibold text-white">atlas · workstation</div>
        <div className="text-[10px] text-[#8b949e]">Ryzen 7 7700 · RX 7800 XT</div>
        <div className="mt-1 font-mono text-[10px] text-[#58a6ff]">10.20.20.15 · Fedora 43</div>
      </div>

      <div className="absolute left-[900px] top-[640px] w-[180px] rounded-xl border border-[#58a6ff]/45 bg-[#131822] p-2.5">
        <div className="text-xs font-semibold text-white">work dock</div>
        <div className="text-[10px] text-[#8b949e]">ThinkPad USB-C dock</div>
        <div className="mt-1 font-mono text-[10px] text-[#58a6ff]">DHCP · Windows 11</div>
      </div>

      <div className="absolute left-[1150px] top-[640px] w-[190px] rounded-xl border border-[#e3b341]/45 bg-[#131822] p-2.5">
        <div className="text-xs font-semibold text-white">PiKVM · IP-KVM</div>
        <div className="text-[10px] text-[#8b949e]">PiKVM V4 Mini</div>
        <div className="mt-1 font-mono text-[10px] text-[#e3b341]">10.20.10.5 · HDMI/USB</div>
      </div>

      <div className="absolute left-[1445px] top-[640px] w-[200px] rounded-xl border border-[#3fb950]/45 bg-[#131822] p-2.5">
        <div className="text-xs font-semibold text-white">SLZB-06 · Zigbee</div>
        <div className="text-[10px] text-[#8b949e]">SMLIGHT · Zigbee over PoE</div>
        <div className="mt-1 font-mono text-[10px] text-[#3fb950]">10.20.40.10</div>
      </div>

      {/* Basement Dashed Zone */}
      <div className="absolute left-[315px] top-[772px] w-[1355px] h-[222px] rounded-2xl border border-dashed border-[#30363d] bg-[#0d1117]/40">
        <div className="px-3 py-1 text-[10px] font-semibold text-[#8b949e]">
          Basement <span className="font-normal">· servers on the UPS</span>
        </div>

        {/* vault NAS */}
        <div className="absolute left-3 top-6 w-[395px] rounded-xl border border-[#f0883e]/55 bg-[#131822] p-2.5">
          <div className="flex items-center justify-between border-b border-[#21262d] pb-1.5">
            <div className="flex items-center gap-1.5">
              <HardDrive className="w-4 h-4 text-[#f0883e]" />
              <div>
                <div className="text-xs font-bold text-white">vault · NAS</div>
                <div className="font-mono text-[9.5px] text-[#8b949e]">Synology DS923+ · 10.20.30.5</div>
              </div>
            </div>
            <span className="rounded border border-[#f0883e]/40 px-1.5 py-0.5 font-mono text-[9.5px] text-[#f0883e]">
              10G
            </span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-[9.5px]">
            <div className="space-y-1">
              <div className="rounded bg-[#0d1117] px-2 py-1">Ryzen R1600 · 32 GB ECC</div>
              <div className="rounded bg-[#0d1117] px-2 py-1">4× 12 TB HDD + 2× NVMe</div>
              <div className="rounded bg-[#0d1117] px-2 py-1 text-[#8b949e]">Hyper Backup · offsite</div>
            </div>
            <div className="rounded border border-[#30363d] bg-[#0d1117] p-1.5">
              <div className="font-semibold text-white mb-1">volume1 (SHR-1 · 32 TB)</div>
              <div className="grid grid-cols-2 gap-0.5 font-mono text-[9px] text-[#8b949e]">
                <span>media · NFS</span>
                <span>photos · NFS</span>
                <span>backups · SMB</span>
                <span>homes · SMB</span>
              </div>
            </div>
          </div>
        </div>

        {/* hydra Proxmox Server + VMs + 5 LXC Container Columns */}
        <div className="absolute left-[422px] top-6 w-[920px] rounded-xl border border-[#f0883e]/55 bg-[#131822] p-2.5">
          <div className="flex items-center justify-between border-b border-[#21262d] pb-1.5 mb-2">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-[#f0883e]" />
              <span className="text-xs font-bold text-white">hydra · server</span>
              <span className="font-mono text-[10px] text-[#8b949e]">
                Minisforum MS-01 · 10.20.10.20 · Proxmox VE 9.1
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[9.5px] font-mono">
              <span className="rounded bg-[#0d1117] px-1.5 py-0.5">i9-13900H · 96 GB DDR5</span>
              <span className="rounded bg-[#0d1117] px-1.5 py-0.5 text-[#3fb950]">VM 100 HAOS</span>
              <span className="rounded bg-[#0d1117] px-1.5 py-0.5 text-[#e3b341]">CT 101 Omada</span>
              <span className="rounded bg-[#0d1117] px-1.5 py-0.5 text-[#58a6ff]">VM 102 Win11</span>
            </div>
          </div>

          <div className="grid grid-cols-5 gap-2">
            {LXC_GROUPS.map((grp) => (
              <div key={grp.title} className="rounded-lg border border-[#30363d] bg-[#0d1117] p-1.5">
                <div className="mb-1 text-[9px] font-bold tracking-wider text-[#f0883e]">
                  {grp.title}
                </div>
                <div className="space-y-1">
                  {grp.items.map((item) => (
                    <div key={item.name} className="rounded border border-[#21262d] bg-[#131822] px-1.5 py-1">
                      <div className="flex items-center justify-between gap-1 text-[9.5px]">
                        <span className="truncate font-semibold text-white">{item.name}</span>
                        {item.badge && (
                          <span className="font-mono text-[8.5px] text-[#8b949e] shrink-0">{item.badge}</span>
                        )}
                      </div>
                      <div className="truncate text-[8.5px] text-[#8b949e]">
                        {item.fqdn || item.sub}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom UPS */}
      <div className="absolute left-[885px] top-[1006px] w-[190px] rounded-xl border border-[#e3b341]/55 bg-[#131822] p-2 text-center shadow-lg">
        <div className="flex items-center justify-center gap-1.5 text-xs font-bold text-white">
          <Zap className="w-3.5 h-3.5 text-[#e3b341]" /> ups · UPS
        </div>
        <div className="text-[9.5px] text-[#8b949e]">APC Back-UPS Pro 1500</div>
      </div>
    </div>
  );
};

const LiveMeshBlueprint: React.FC<{
  config: SanitizedHomelabConfig;
  hosts: Record<string, HostTelemetry>;
  containers: ContainerInfo[];
  appHealth: Record<string, AppHealthStatus>;
}> = ({ config, hosts, containers, appHealth }) => {
  const privacy = usePrivacy();
  const meshColors = ['#58a6ff', '#f0883e', '#3fb950', '#bc8cff', '#39c5cf'];
  const reachableApps = config.apps.filter((a) => appHealth[a.id]?.reachable).length;

  return (
    <div className="min-w-[1180px] p-6 space-y-5 text-[#e6edf3]">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="rounded-xl border border-[#30363d] bg-[#131822] p-3 w-full max-w-sm">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#8b949e]">
            Live Tailscale Mesh & Nodes
          </div>
          <div className="space-y-1.5">
            {config.servers.map((srv, idx) => {
              const c = meshColors[idx % meshColors.length];
              const online = hosts[srv.id]?.online;
              return (
                <div key={srv.id} className="flex items-center justify-between text-[11px] border-b border-[#21262d] pb-1 last:border-0">
                  <div className="flex items-center gap-2">
                    <span
                      className={`h-2 w-2 rounded-full ${online ? 'bg-emerald-400' : 'bg-rose-400'}`}
                    />
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[9.5px] font-semibold"
                      style={{ backgroundColor: `${c}22`, color: c, border: `1px solid ${c}55` }}
                    >
                      {privacy.redactHostName(srv.id, srv.name)}
                    </span>
                    <span className="text-[#8b949e] truncate max-w-[140px]">{srv.os}</span>
                  </div>
                  <span className="font-mono text-[10.5px] text-[#c9d1d9]">
                    {privacy.redactIp(srv.tailscaleIp)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-full border border-[#39c5cf]/50 bg-[#131822] px-6 py-3 text-center shadow-lg">
          <div className="flex items-center justify-center gap-2 text-sm font-bold text-white">
            <Network className="w-4 h-4 text-[#39c5cf]" /> Tailscale WireGuard Mesh
          </div>
          <p className="font-mono text-[10.5px] text-[#8b949e]">
            {config.servers.filter((s) => hosts[s.id]?.online).length}/{config.servers.length} nodes ·{' '}
            {containers.filter((c) => c.state === 'running').length} running containers
          </p>
        </div>

        <div className="rounded-xl border border-[#30363d] bg-[#131822] p-3 text-[10.5px] text-[#8b949e] w-64 space-y-1">
          <div className="font-semibold uppercase tracking-wider mb-1">Live Blueprint</div>
          <div className="flex justify-between">
            <span>Mode</span>
            <span className="font-mono text-white">{config.demoMode ? 'Demo' : 'Live'}</span>
          </div>
          <div className="flex justify-between">
            <span>Apps reachable</span>
            <span className="font-mono text-white">{reachableApps}/{config.apps.length}</span>
          </div>
          <div className="flex justify-between">
            <span>Flows</span>
            <span className="font-mono text-white">{config.flows.length}</span>
          </div>
        </div>
      </div>

      {/* Live Server Blueprint Cards */}
      <div
        className={`grid gap-4 ${
          config.servers.length === 2 ? 'grid-cols-2' : 'grid-cols-3'
        }`}
      >
        {config.servers.map((srv, idx) => {
          const telemetry = hosts[srv.id];
          const srvContainers = containers.filter((c) => c.serverId === srv.id);
          const color = meshColors[idx % meshColors.length];
          const grouped = srvContainers.reduce<Record<string, ContainerInfo[]>>((acc, c) => {
            const k = c.project || 'standalone';
            if (!acc[k]) acc[k] = [];
            acc[k].push(c);
            return acc;
          }, {});

          return (
            <div
              key={srv.id}
              className="rounded-xl border bg-[#131822] p-3.5 space-y-3"
              style={{ borderColor: `${color}66` }}
            >
              <div className="flex items-center justify-between border-b border-[#21262d] pb-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Server className="w-4 h-4 shrink-0" style={{ color }} />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-white">
                      {privacy.redactHostName(srv.id, srv.name)}
                    </div>
                    <div className="truncate font-mono text-[10px] text-[#8b949e]">
                      {privacy.redactIp(srv.tailscaleIp)} · {privacy.redactHostName(srv.id, srv.hostname)}
                    </div>
                  </div>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] ${
                    telemetry?.online ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                  }`}
                >
                  {telemetry?.online ? `${formatPercent(telemetry.cpuPercent)} CPU` : 'offline'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5 text-[10px]">
                <div className="rounded bg-[#0d1117] px-2 py-1.5 flex items-center gap-1.5">
                  <Cpu className="w-3 h-3 text-[#8b949e] shrink-0" />
                  <span className="truncate">{srv.specs.cpuModel} ({srv.specs.cores}C)</span>
                </div>
                <div className="rounded bg-[#0d1117] px-2 py-1.5 font-mono">
                  RAM: {telemetry ? formatGbUsage(telemetry.memoryUsedGb, telemetry.memoryTotalGb) : `${srv.specs.memoryGb}G`}
                </div>
              </div>

              {telemetry?.disks && telemetry.disks.length > 0 && (
                <div className="rounded-lg border border-[#30363d] bg-[#0d1117] p-2 space-y-1">
                  <div className="text-[9.5px] font-semibold uppercase tracking-wider text-[#8b949e]">
                    Storage Pools
                  </div>
                  {telemetry.disks.map((d) => (
                    <div key={d.mountpoint} className="flex items-center justify-between font-mono text-[10px]">
                      <span className="truncate text-[#c9d1d9]">{privacy.redactPath(normalizeDisplayMountPath(d.mountpoint, config.hostFsPrefix))}</span>
                      <span className="text-[#8b949e]">
                        {formatGbUsage(d.usedGb, d.totalGb, ' GB')} ({formatPercent(d.usedPercent)})
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {Object.keys(grouped).length > 0 && (
                <div className="space-y-2">
                  <div className="text-[9.5px] font-semibold uppercase tracking-wider text-[#8b949e]">
                    Containers ({srvContainers.length})
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {Object.entries(grouped).map(([stack, items]) => (
                      <div key={stack} className="rounded-lg border border-[#30363d] bg-[#0d1117] p-1.5">
                        <div className="mb-1 truncate font-mono text-[9px] font-bold uppercase" style={{ color }}>
                          {stack}
                        </div>
                        <div className="space-y-0.5">
                          {items.slice(0, 6).map((c) => (
                            <div key={c.id} className="flex items-center justify-between gap-1 text-[9.5px]">
                              <span className="truncate text-[#e6edf3]">{c.name}</span>
                              <span
                                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                  c.state === 'running' ? 'bg-emerald-400' : 'bg-rose-400'
                                }`}
                              />
                            </div>
                          ))}
                          {items.length > 6 && (
                            <div className="text-[8.5px] text-[#8b949e]">+{items.length - 6} more</div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const GoblinDiagramModal: React.FC<GoblinDiagramModalProps> = ({
  open,
  onClose,
  config,
  hosts,
  containers,
  appHealth,
}) => {
  const [mode, setMode] = useState<'goblin' | 'live'>('goblin');
  const getInitialZoom = (nextMode: 'goblin' | 'live') => {
    if (typeof window !== 'undefined' && window.innerWidth < 640) {
      return nextMode === 'goblin' ? 0.36 : 0.45;
    }
    return nextMode === 'goblin' ? 0.78 : 0.92;
  };
  const [zoom, setZoom] = useState(() => getInitialZoom('goblin'));
  const [pan, setPan] = useState({ x: 16, y: 16 });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef({ x: 16, y: 16 });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const dragRef = useRef<{
    active: boolean;
    pointerId: number | null;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const setView = (nextZoom: number, nextPan: { x: number; y: number }) => {
    zoomRef.current = nextZoom;
    panRef.current = nextPan;
    setZoom(nextZoom);
    setPan(nextPan);
    if (canvasRef.current) {
      canvasRef.current.style.transform = `translate3d(${nextPan.x}px, ${nextPan.y}px, 0) scale(${nextZoom})`;
    }
  };

  const resetView = useMemo(
    () => () => {
      setView(getInitialZoom(mode), { x: 16, y: 16 });
    },
    [mode],
  );

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex flex-col bg-[#080b10] animate-modal-in"
      role="dialog"
      aria-modal="true"
      aria-label="Goblinmine Homelab Diagram Easter Egg"
    >
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#21262d] bg-[#0d1117] px-3 sm:px-4 pt-[max(0.625rem,env(safe-area-inset-top,0px))] pb-2.5">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 text-[10.5px] font-medium text-emerald-300">
            <Sparkles className="w-3 h-3" /> Easter Egg
          </span>
          <span className="text-sm font-semibold text-white">Goblinmine Homelab Blueprint</span>
          <a
            href="https://github.com/Goblinmine/homelab-diagram"
            target="_blank"
            rel="noreferrer"
            className="hidden sm:inline-flex items-center gap-1 text-xs text-[#8b949e] hover:text-white transition"
          >
            Goblinmine/homelab-diagram <ExternalLink className="w-3 h-3" />
          </a>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#30363d] bg-[#131822] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setMode('goblin');
                setView(getInitialZoom('goblin'), { x: 16, y: 16 });
              }}
              className={`rounded-lg px-2.5 py-1 font-medium cursor-pointer transition ${
                mode === 'goblin' ? 'bg-white/12 text-white' : 'text-[#8b949e] hover:text-white'
              }`}
            >
              Goblinmine Example
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('live');
                setView(getInitialZoom('live'), { x: 16, y: 16 });
              }}
              className={`rounded-lg px-2.5 py-1 font-medium cursor-pointer transition ${
                mode === 'live' ? 'bg-white/12 text-white' : 'text-[#8b949e] hover:text-white'
              }`}
            >
              Your Live Mesh
            </button>
          </div>

          <div className="inline-flex items-center gap-1 rounded-xl border border-[#30363d] bg-[#131822] px-1.5 py-1 text-xs text-[#c9d1d9]">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.35, Number((z - 0.1).toFixed(2))))}
              className="p-0.5 hover:text-white cursor-pointer"
              title="Zoom out"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="w-11 text-center font-mono text-[11px]">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.1).toFixed(2))))}
              className="p-0.5 hover:text-white cursor-pointer"
              title="Zoom in"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={resetView}
              className="p-0.5 hover:text-white cursor-pointer"
              title="Reset zoom & pan"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 rounded-xl border border-[#30363d] bg-[#131822] px-2.5 py-1.5 text-xs text-[#c9d1d9] hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" /> Close
          </button>
        </div>
      </div>

      {/* Pannable & Zoomable Blueprint Canvas */}
      <div
        className="relative flex-1 overflow-hidden cursor-grab active:cursor-grabbing pb-[env(safe-area-inset-bottom,0px)]"
        style={{
          backgroundImage: 'radial-gradient(rgba(255,255,255,0.06) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
          touchAction: 'none',
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = {
            active: true,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            origX: panRef.current.x,
            origY: panRef.current.y,
          };
        }}
        onPointerMove={(e) => {
          if (!dragRef.current.active || dragRef.current.pointerId !== e.pointerId) return;
          const x = dragRef.current.origX + (e.clientX - dragRef.current.startX);
          const y = dragRef.current.origY + (e.clientY - dragRef.current.startY);
          panRef.current = { x, y };
          if (canvasRef.current) {
            canvasRef.current.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${zoomRef.current})`;
          }
        }}
        onPointerUp={(e) => {
          if (dragRef.current.pointerId === e.pointerId) {
            dragRef.current.active = false;
            dragRef.current.pointerId = null;
            setPan({ ...panRef.current });
          }
        }}
        onPointerCancel={() => {
          if (dragRef.current.active) {
            dragRef.current.active = false;
            dragRef.current.pointerId = null;
            setPan({ ...panRef.current });
          }
        }}
        onWheel={(e) => {
          const delta = e.deltaY > 0 ? -0.06 : 0.06;
          setZoom((z) => Math.max(0.25, Math.min(1.8, Number((z + delta).toFixed(2)))));
        }}
      >
        <div
          ref={canvasRef}
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
            transformOrigin: '0 0',
          }}
        >
          {mode === 'goblin' ? (
            <ClassicGoblinBlueprint />
          ) : (
            <LiveMeshBlueprint
              config={config}
              hosts={hosts}
              containers={containers}
              appHealth={appHealth}
            />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};
