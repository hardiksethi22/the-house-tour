import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { SanitizedHomelabConfig } from '../../../shared/types';

export const PRIVACY_STORAGE_KEY = 'homelab_privacy_mode';

function stableHash(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function classifySyntheticIp(ip: string): string {
  if (ip === '127.0.0.1' || ip === '0.0.0.0' || ip === '::1') return ip;
  const h = stableHash(ip);
  const lastOctet = 50 + (h % 180);
  if (ip.includes(':')) {
    return `2001:db8::${(h & 0xffff).toString(16)}`;
  }
  const parts = ip.split('.').map(Number);
  if (parts.length === 4) {
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) {
      return `100.64.0.${lastOctet}`;
    }
    if (
      parts[0] === 192 &&
      parts[1] === 168
    ) {
      return `192.0.2.${lastOctet}`;
    }
    if (parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)) {
      return `192.0.2.${lastOctet}`;
    }
  }
  return `198.51.100.${lastOctet}`;
}

export interface PrivacyLinkProps {
  href: string;
  target?: string;
  rel?: string;
  onClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void;
}

export interface PrivacyContextValue {
  enabled: boolean;
  setEnabled: (v: boolean) => void;
  toggle: () => void;
  redactHostName: (serverId?: string, rawName?: string) => string;
  redactIp: (rawIp?: string) => string;
  redactUser: (rawUser?: string) => string;
  redactUrl: (rawUrl?: string) => string;
  redactPath: (rawPath?: string) => string;
  redactText: (rawText: string) => string;
  redactNetworkOnly: (rawText: string) => string;
  redactBrandName: (rawName?: string) => string;
  redactBrandSubtitle: (rawSubtitle?: string) => string;
  safeHref: (rawUrl?: string) => string;
  linkProps: (rawUrl?: string, onExtraClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void) => PrivacyLinkProps;
}

const DEFAULT_VALUE: PrivacyContextValue = {
  enabled: false,
  setEnabled: () => {},
  toggle: () => {},
  redactHostName: (_id, name) => name || '',
  redactIp: (ip) => ip || '',
  redactUser: (u) => u || '',
  redactUrl: (u) => u || '',
  redactPath: (p) => p || '',
  redactText: (t) => t,
  redactNetworkOnly: (t) => t,
  redactBrandName: (n) => n || '',
  redactBrandSubtitle: (s) => s || '',
  safeHref: (u) => u || '#',
  linkProps: (u, onExtraClick) => ({
    href: u || '#',
    target: '_blank',
    rel: 'noreferrer',
    onClick: onExtraClick,
  }),
};

const PrivacyContext = createContext<PrivacyContextValue>(DEFAULT_VALUE);

export function usePrivacy(): PrivacyContextValue {
  return useContext(PrivacyContext);
}

const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;
const IPV6_RE = /\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{0,4}\b/g;
const TS_DOMAIN_RE = /\b([a-zA-Z0-9-]+)\.[a-zA-Z0-9-]+\.ts\.net\b/g;

export const PrivacyProvider: React.FC<{
  config: SanitizedHomelabConfig | null;
  children: React.ReactNode;
}> = ({ config, children }) => {
  const [enabled, setEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PRIVACY_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(PRIVACY_STORAGE_KEY, String(enabled));
    } catch {
      // ignore
    }
  }, [enabled]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setEnabled((cur) => !cur);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toggle = useCallback(() => setEnabled((v) => !v), []);

  const value = useMemo<PrivacyContextValue>(() => {
    if (!enabled) {
      return {
        ...DEFAULT_VALUE,
        enabled: false,
        setEnabled,
        toggle,
      };
    }
    const redactor = buildPrivacyRedactor(config);
    return {
      ...redactor,
      setEnabled,
      toggle,
    };
  }, [enabled, config, toggle]);

  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>;
};

export function buildPrivacyRedactor(config: SanitizedHomelabConfig | null): PrivacyContextValue {
    const hostAliasById = new Map<string, string>();
    const tokenReplacements = new Map<string, string>();
    const ipReplacements = new Map<string, string>();
    const userReplacements = new Map<string, string>();

    const servers = config?.servers || [];
    const serverIpSet = new Set<string>();
    const serverTokenSet = new Set<string>();

    servers.forEach((srv, idx) => {
      const prefix =
        srv.metricsMode === 'ssh-termux'
          ? 'edge-node'
          : idx === 0
            ? 'cloud-arm'
            : idx === 1
              ? 'home-node'
              : 'compute-node';
      const alias = `${prefix}-0${idx + 1}`;
      hostAliasById.set(srv.id, alias);

      const synthTsIp = `100.64.0.${10 + idx}`;
      if (srv.tailscaleIp) {
        ipReplacements.set(srv.tailscaleIp, synthTsIp);
        serverIpSet.add(srv.tailscaleIp);
      }
      if (srv.lanIp) ipReplacements.set(srv.lanIp, `192.0.2.${10 + idx}`);

      if (srv.name) {
        tokenReplacements.set(srv.name, alias);
        serverTokenSet.add(srv.name.toLowerCase());
      }
      if (srv.hostname) {
        tokenReplacements.set(srv.hostname, `${alias}.local`);
        serverTokenSet.add(srv.hostname.toLowerCase());
      }
      serverTokenSet.add(srv.id.toLowerCase());
      if (srv.sshUsername) {
        const aliasUser = srv.metricsMode === 'ssh-termux' ? 'edge' : 'admin';
        userReplacements.set(srv.sshUsername, aliasUser);
      }
    });

    if (config?.brand?.name) {
      tokenReplacements.set(config.brand.name, 'homelab-mesh');
    }

    // Sequential gap-free aliases (peer-01, peer-02, ...) for non-server Tailnet peers
    const dynamicPeerAliasByName = new Map<string, string>();
    let peerSeq = 0;
    const allocPeerAlias = (key: string): string => {
      const k = key.toLowerCase();
      const existing = dynamicPeerAliasByName.get(k);
      if (existing) return existing;
      peerSeq += 1;
      const alias = `peer-${String(peerSeq).padStart(2, '0')}`;
      dynamicPeerAliasByName.set(k, alias);
      return alias;
    };

    (config?.tailscale?.peers || []).forEach((p, idx) => {
      const isConfiguredServer =
        serverIpSet.has(p.tailscaleIp) ||
        serverTokenSet.has(p.id.toLowerCase()) ||
        serverTokenSet.has(p.name.toLowerCase());
      if (!ipReplacements.has(p.tailscaleIp)) {
        ipReplacements.set(p.tailscaleIp, `100.64.0.${30 + idx}`);
      }
      if (p.lanIp && !ipReplacements.has(p.lanIp)) {
        ipReplacements.set(p.lanIp, `192.0.2.${30 + idx}`);
      }
      if (!isConfiguredServer && p.name && !tokenReplacements.has(p.name)) {
        const alias = allocPeerAlias(p.name);
        tokenReplacements.set(p.name, alias);
        const spaced = p.name.replace(/-/g, ' ');
        if (spaced !== p.name && !tokenReplacements.has(spaced)) {
          tokenReplacements.set(spaced, alias);
        }
      }
    });

    if (config?.tailscale?.tailnetName) {
      tokenReplacements.set(config.tailscale.tailnetName, 'example.ts.net');
    }

    const redactIp = (rawIp?: string): string => {
      if (!rawIp) return '';
      if (ipReplacements.has(rawIp)) return ipReplacements.get(rawIp)!;
      return classifySyntheticIp(rawIp);
    };

    const redactHostName = (serverId?: string, rawName?: string): string => {
      if (serverId && hostAliasById.has(serverId)) return hostAliasById.get(serverId)!;
      if (rawName && tokenReplacements.has(rawName)) return tokenReplacements.get(rawName)!;
      if (serverId?.startsWith('live-') && rawName) {
        return allocPeerAlias(rawName);
      }
      return rawName || 'node-01';
    };

    const redactUser = (rawUser?: string): string => {
      if (!rawUser) return 'admin';
      return userReplacements.get(rawUser) || 'admin';
    };

    const redactNetworkOnly = (rawText: string): string => {
      if (!rawText) return rawText;
      let out = rawText.replace(IPV4_RE, (match) => redactIp(match));
      out = out.replace(IPV6_RE, (match) => {
        if (match === '::1') return match;
        return redactIp(match);
      });
      out = out.replace(TS_DOMAIN_RE, (_full, sub: string) => {
        const mapped = tokenReplacements.get(sub) || `node-${(stableHash(sub) % 89) + 10}`;
        return `${mapped}.example.ts.net`;
      });
      return out;
    };

    const sortedTokens = Array.from(tokenReplacements.entries())
      .filter(([k]) => k.length >= 3)
      .sort((a, b) => b[0].length - a[0].length);
    const tokenRegex =
      sortedTokens.length > 0
        ? new RegExp(sortedTokens.map(([k]) => escapeRegExp(k)).join('|'), 'g')
        : null;

    if (!userReplacements.has('ubuntu')) {
      userReplacements.set('ubuntu', 'admin');
    }

    const sortedUsers = Array.from(userReplacements.entries())
      .filter(([k]) => k.length >= 2)
      .sort((a, b) => b[0].length - a[0].length);

    const redactText = (rawText: string): string => {
      if (!rawText) return rawText;
      let out = redactNetworkOnly(rawText);
      // Container registry owner redaction (ghcr.io/<owner>/repo -> ghcr.io/demo-org/repo)
      out = out.replace(/\bghcr\.io\/([a-zA-Z0-9._-]+)\//gi, 'ghcr.io/demo-org/');
      // Tailnet DERP region redaction (DERP:bom / DERP bom -> DERP:rel / DERP rel)
      out = out.replace(/\bDERP(:|\s+)[a-z0-9_-]{2,8}\b/gi, 'DERP$1rel');
      // Personal lab dirs, mounts, hardware names & cloud provider hints
      out = out.replace(/sethihomelab([a-zA-Z0-9._-]*)/gi, 'homelab$1');
      out = out.replace(/\/mnt\/dell-immich\b/gi, '/mnt/nas-photos');
      out = out.replace(/\bdell-immich\b/gi, 'nas-photos');
      out = out.replace(/\bPixel\s*9(?:\s*Pro\s*XL)?\b/gi, 'mobile-01');
      out = out.replace(/\biPhone\s*\d+(?:\s*Pro(?:\s*Max)?)?\b/gi, 'mobile-02');
      out = out.replace(/\bOnePlus\s*Nord\b/gi, 'edge-node-03');
      out = out.replace(/\bMi\s*Box\b/gi, 'media-box-01');
      out = out.replace(/\bCaddy\s*\(OCI\)/gi, 'Caddy (Edge)');
      out = out.replace(/\bOCI\b/g, 'Cloud');
      out = out.replace(/\bOracle\s+Cloud\b/gi, 'Cloud Host');
      if (tokenRegex) {
        out = out.replace(tokenRegex, (m) => tokenReplacements.get(m) || m);
      }
      for (const [u, alias] of sortedUsers) {
        const homeAlias = u === 'ubuntu' ? 'ops' : alias;
        out = out.replace(new RegExp(`(/home/)${escapeRegExp(u)}(?=/|$)`, 'g'), `$1${homeAlias}`);
        // Handle ANSI color escapes immediately before `user@` (e.g. `\x1b[01;32mubuntu@host`)
        out = out.replace(
          new RegExp(`(^|[^a-zA-Z0-9_]|\\x1b\\[[0-9;]*[a-zA-Z])${escapeRegExp(u)}@`, 'g'),
          `$1${alias}@`,
        );
      }
      return out;
    };

    const redactPath = (rawPath?: string): string => {
      if (!rawPath) return '';
      return redactText(rawPath);
    };

    const redactUrl = (rawUrl?: string): string => {
      if (!rawUrl) return '';
      return redactText(rawUrl);
    };

    const redactBrandName = (_rawName?: string): string => 'homelab-mesh';
    const redactBrandSubtitle = (_rawSubtitle?: string): string => 'Mesh Control';
    const safeHref = (_rawUrl?: string): string => '#redacted';
    const linkProps = (
      _rawUrl?: string,
      onExtraClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void,
    ): PrivacyLinkProps => ({
      href: '#redacted',
      onClick: (e) => {
        e.preventDefault();
        onExtraClick?.(e);
      },
    });

    return {
      enabled: true,
      setEnabled: () => {},
      toggle: () => {},
      redactHostName,
      redactIp,
      redactUser,
      redactUrl,
      redactPath,
      redactText,
      redactNetworkOnly,
      redactBrandName,
      redactBrandSubtitle,
      safeHref,
      linkProps,
    };
}
