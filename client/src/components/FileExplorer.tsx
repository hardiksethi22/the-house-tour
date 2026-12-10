import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  File as FileIcon,
  FileCode2,
  FileImage,
  Folder,
  FolderOpen,
  HardDrive,
  Home,
  Lock,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Upload,
  WrapText,
  X,
} from 'lucide-react';
import type {
  FileEntry,
  FileListResponse,
  FileReadResponse,
  HostTelemetry,
  SanitizedServerConfig,
} from '../../../shared/types';
import { normalizeDisplayMountPath } from '../utils/format';
import { copyToClipboard } from '../utils/clipboard';
import { usePrivacy } from '../utils/privacy';
import { buildStaticDemoFileContent, buildStaticDemoFiles } from '../utils/staticDemo';

interface FileExplorerProps {
  servers: SanitizedServerConfig[];
  hosts: Record<string, HostTelemetry>;
  selectedServerId: string;
  initialPath?: string;
  navigationNonce?: number;
  pinRequired: boolean;
  demoMode?: boolean;
  staticMode?: boolean;
  readOnly?: boolean;
  hostFsPrefix?: string;
  onSelectServer: (serverId: string) => void;
}

const SENSITIVE_NAME_RE =
  /^(?:\.env(?:\..+)?|id_(?:ed25519|rsa|ecdsa|dsa)(?:\..*)?|authorized_keys|shadow|gshadow|master\.key)$/i;
const SENSITIVE_SUBSTR_RE = /(?:\.pem|\.key|\.p12|\.pfx|\.kdbx|secret|credential|token|\.kubeconfig)$/i;

function isSensitiveFilenameClient(name: string): boolean {
  return SENSITIVE_NAME_RE.test(name) || SENSITIVE_SUBSTR_RE.test(name);
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.json', '.yaml', '.yml', '.toml', '.ini', '.conf',
  '.sh', '.bash', '.zsh', '.py', '.md', '.env', '.sql', '.xml', '.css', '.html',
]);

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getExt(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

export const FileExplorer: React.FC<FileExplorerProps> = ({
  servers,
  hosts,
  selectedServerId,
  initialPath,
  navigationNonce = 0,
  pinRequired,
  demoMode = false,
  staticMode = false,
  readOnly = false,
  hostFsPrefix,
  onSelectServer,
}) => {
  const privacy = usePrivacy();
  const activeServer = servers.find((s) => s.id === selectedServerId) || servers[0];
  const activeServerId = activeServer?.id || '';

  const [pin, setPin] = useState(() => sessionStorage.getItem('homelab_pin') || '');
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [unlocked, setUnlocked] = useState(
    () => !pinRequired || Boolean(sessionStorage.getItem('homelab_pin')),
  );

  const [location, setLocation] = useState<{ serverId: string; path: string }>(() => ({
    serverId: activeServerId,
    path: initialPath || '~',
  }));
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState(initialPath || '~');
  const [listing, setListing] = useState<FileListResponse | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [filterText, setFilterText] = useState('');
  const [showHidden, setShowHidden] = useState(false);

  const [selectedFile, setSelectedFile] = useState<FileReadResponse | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [imageObjectUrl, setImageObjectUrl] = useState<string | null>(null);
  const [wordWrap, setWordWrap] = useState(true);
  const [revealedPaths, setRevealedPaths] = useState<Set<string>>(() => new Set());
  const [copiedKey, setCopiedKey] = useState<'path' | 'content' | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canUpload = !readOnly && !staticMode && !demoMode;

  useEffect(() => {
    if (!pinRequired) setUnlocked(true);
  }, [pinRequired]);

  useEffect(() => {
    if (!activeServerId) return;
    const nextPath = initialPath || '~';
    setLocation({ serverId: activeServerId, path: nextPath });
    setPathDraft(nextPath);
    setListing(null);
    setSelectedFile(null);
    setFileError(null);
    setListError(null);
    setEditingPath(false);
    setFilterText('');
  }, [activeServerId, navigationNonce, initialPath]);

  const buildHeaders = useCallback((): HeadersInit => {
    return pin ? { 'x-terminal-pin': pin } : {};
  }, [pin]);

  useEffect(() => {
    if (!activeServerId || location.serverId !== activeServerId) return;
    if (pinRequired && !unlocked) return;

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8500);

    const run = async () => {
      setListLoading(true);
      setListError(null);
      if (staticMode) {
        const resData = buildStaticDemoFiles(location.serverId, location.path);
        setListing(resData);
        setPathDraft(resData.path);
        setListLoading(false);
        return;
      }
      try {
        const params = new URLSearchParams({
          serverId: location.serverId,
          path: location.path,
          ...(demoMode ? { demo: '1' } : {}),
        });
        const res = await fetch(`/api/files/list?${params.toString()}`, {
          headers: buildHeaders(),
          signal: controller.signal,
        });
        if (res.status === 401) {
          setUnlocked(false);
          setPinError('Session locked — enter Terminal PIN');
          return;
        }
        const data = (await res.json()) as FileListResponse & { error?: string };
        if (!res.ok) {
          throw new Error(data.error || `Failed to list directory (${res.status})`);
        }
        if (controller.signal.aborted) return;
        setListing(data);
        setPathDraft(data.path);
      } catch (err) {
        if (timedOut) {
          setListError(
            `Directory request timed out after 8s (${location.path}) — possible stale mount or SSH host unreachable`,
          );
          return;
        }
        if (controller.signal.aborted) return;
        setListError(err instanceof Error ? err.message : String(err));
      } finally {
        window.clearTimeout(timeoutId);
        if (!controller.signal.aborted || timedOut) {
          setListLoading(false);
        }
      }
    };

    void run();
    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [activeServerId, location.serverId, location.path, refreshNonce, pinRequired, unlocked, buildHeaders, demoMode, staticMode]);

  useEffect(() => {
    let activeUrl: string | null = null;
    if (!selectedFile?.isImage || !activeServerId) {
      setImageObjectUrl(null);
      return;
    }

    const loadImage = async () => {
      try {
        const params = new URLSearchParams({
          serverId: activeServerId,
          path: selectedFile.path,
          inline: '1',
        });
        const res = await fetch(`/api/files/download?${params.toString()}`, {
          headers: buildHeaders(),
        });
        if (!res.ok) return;
        const blob = await res.blob();
        activeUrl = URL.createObjectURL(blob);
        setImageObjectUrl(activeUrl);
      } catch {
        // Ignore preview fetch failure
      }
    };

    void loadImage();
    return () => {
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [selectedFile?.path, selectedFile?.isImage, activeServerId, buildHeaders]);

  const navigateToPath = (nextPath: string) => {
    if (!activeServerId) return;
    setSelectedFile(null);
    setFileError(null);
    setEditingPath(false);
    setFilterText('');
    setLocation({ serverId: activeServerId, path: nextPath });
  };

  const openEntry = async (entry: FileEntry) => {
    if (!activeServerId) return;
    if (entry.kind === 'dir' || entry.isDir) {
      navigateToPath(entry.path);
      return;
    }

    setFileLoading(true);
    setFileError(null);
    if (staticMode) {
      setSelectedFile(buildStaticDemoFileContent(activeServerId, entry.path));
      setFileLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 9000);
    try {
      const params = new URLSearchParams({
        serverId: activeServerId,
        path: entry.path,
        ...(demoMode ? { demo: '1' } : {}),
      });
      const res = await fetch(`/api/files/read?${params.toString()}`, {
        headers: buildHeaders(),
        signal: controller.signal,
      });
      if (res.status === 401) {
        setUnlocked(false);
        return;
      }
      const data = (await res.json()) as FileReadResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Failed to read file (${res.status})`);
      }
      setSelectedFile(data);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setFileError(`File read timed out after 9s (${entry.path})`);
      } else {
        setFileError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      window.clearTimeout(timer);
      setFileLoading(false);
    }
  };

  const handleDownload = async () => {
    if (!activeServerId || !selectedFile) return;
    setDownloading(true);
    try {
      const params = new URLSearchParams({ serverId: activeServerId, path: selectedFile.path });
      const res = await fetch(`/api/files/download?${params.toString()}`, {
        headers: buildHeaders(),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = selectedFile.name;
      a.click();
      URL.revokeObjectURL(href);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(false);
    }
  };

  const uploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (!activeServerId || files.length === 0) return;
    if (!canUpload) {
      setListError(readOnly ? 'File uploads are disabled in READ_ONLY mode' : 'File uploads are disabled in Demo Mode');
      return;
    }
    const targetDir = listing?.serverId === activeServerId ? listing.path : location.path;
    setUploading(true);
    setListError(null);
    setUploadStatus(null);
    let uploadedCount = 0;

    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        setUploadStatus(`Uploading ${f.name} (${i + 1}/${files.length})...`);
        const params = new URLSearchParams({
          serverId: activeServerId,
          path: targetDir || '~',
          filename: f.name,
        });
        const res = await fetch(`/api/files/upload?${params.toString()}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            ...(pin ? { 'x-terminal-pin': pin } : {}),
          },
          body: f,
        });
        if (res.status === 401) {
          setUnlocked(false);
          return;
        }
        const payload = (await res.json().catch(() => ({}))) as { error?: string; size?: number };
        if (!res.ok) {
          throw new Error(payload.error || `Upload failed for ${f.name} (${res.status})`);
        }
        uploadedCount++;
      }
      setUploadStatus(
        uploadedCount === 1
          ? `Uploaded ${files[0].name} to ${targetDir}`
          : `Uploaded ${uploadedCount} files to ${targetDir}`,
      );
      setRefreshNonce((n) => n + 1);
      window.setTimeout(() => {
        setUploadStatus((prev) => (prev?.startsWith('Uploaded ') ? null : prev));
      }, 3500);
    } catch (err) {
      setUploadStatus(null);
      setListError(err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const verifyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError('');
    try {
      const res = await fetch('/api/pin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pinInput }),
      });
      const data = (await res.json()) as { valid: boolean };
      if (data.valid) {
        sessionStorage.setItem('homelab_pin', pinInput);
        setPin(pinInput);
        setUnlocked(true);
      } else {
        setPinError('Incorrect terminal PIN');
      }
    } catch {
      setPinError('Verification failed');
    }
  };

  const copyText = async (key: 'path' | 'content', value: string) => {
    const ok = await copyToClipboard(value, {
      toastLabel: key === 'path' ? 'Copied path' : 'Copied file contents',
    });
    if (ok) {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1400);
    }
  };

  const activeResolvedPath = listing?.serverId === activeServerId ? listing.path : location.path;

  const visibleEntries = useMemo(() => {
    if (listing?.serverId !== activeServerId) return [];
    const q = filterText.trim().toLowerCase();
    return listing.entries.filter((entry) => {
      if (!showHidden && entry.name.startsWith('.')) return false;
      if (q && !entry.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [listing, activeServerId, showHidden, filterText]);

  const breadcrumbs = useMemo(() => {
    if (!activeResolvedPath || activeResolvedPath === '~') {
      return [{ label: '~', path: '~' }];
    }
    const prefix = `/${(hostFsPrefix || '/hostfs').trim().replace(/^\/+|\/+$/g, '')}`;
    if (
      prefix !== '/' &&
      (activeResolvedPath === prefix || activeResolvedPath.startsWith(`${prefix}/`))
    ) {
      const rest = activeResolvedPath === prefix ? '' : activeResolvedPath.slice(prefix.length);
      const parts = rest.split('/').filter(Boolean);
      const list: Array<{ label: string; path: string }> = [{ label: '/', path: prefix }];
      let acc = prefix;
      for (const part of parts) {
        acc += `/${part}`;
        list.push({ label: part, path: acc });
      }
      return list;
    }
    const parts = activeResolvedPath.split('/').filter(Boolean);
    const list: Array<{ label: string; path: string }> = [{ label: '/', path: '/' }];
    let acc = '';
    for (const part of parts) {
      acc += `/${part}`;
      list.push({ label: part, path: acc });
    }
    return list;
  }, [activeResolvedPath, hostFsPrefix]);

  const quickPaths = useMemo(() => {
    if (!activeServer) return [];
    const home = listing?.serverId === activeServerId ? listing.homePath || '~' : '~';
    const list: Array<{ label: string; path: string; isMount?: boolean }> = [
      { label: 'Home (~)', path: home },
      { label: 'Root /', path: '/' },
    ];
    for (const m of activeServer.mounts || []) {
      if (m && !list.some((item) => item.path === m)) {
        list.push({ label: normalizeDisplayMountPath(m, hostFsPrefix), path: m, isMount: true });
      }
    }
    const disks = hosts[activeServer.id]?.disks || [];
    for (const d of disks) {
      if (d.mountpoint && !list.some((item) => item.path === d.mountpoint)) {
        list.push({
          label: normalizeDisplayMountPath(d.mountpoint, hostFsPrefix),
          path: d.mountpoint,
          isMount: true,
        });
      }
    }
    return list;
  }, [activeServer, activeServerId, hosts, listing, hostFsPrefix]);

  if (!activeServer) return null;

  return (
    <section className="liquid-glass rounded-3xl p-4 sm:p-5 space-y-4">
      {/* Header + Server Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold tracking-tight ink-1">Files</h2>

        <div className="surface-chip flex flex-wrap items-center gap-1 rounded-2xl p-1">
          {servers.map((srv) => {
            const active = srv.id === activeServer.id;
            const online = hosts[srv.id]?.online;
            return (
              <button
                key={srv.id}
                type="button"
                onClick={() => {
                  setListing(null);
                  setSelectedFile(null);
                  setFileError(null);
                  setListError(null);
                  setFilterText('');
                  setLocation({ serverId: srv.id, path: '~' });
                  setPathDraft('~');
                  onSelectServer(srv.id);
                }}
                className={`inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-medium transition cursor-pointer ${
                  active ? 'liquid-pill ink-1' : 'ink-2 hover:ink-1'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    online ? 'bg-emerald-400' : 'bg-rose-400'
                  }`}
                />
                <Server className="w-3.5 h-3.5 opacity-80" />
                <span>{privacy.redactHostName(srv.id, srv.name)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {pinRequired && !unlocked ? (
        <form
          onSubmit={verifyPin}
          className="surface-chip flex flex-col items-center justify-center gap-3 rounded-2xl p-8 text-center"
        >
          <div className="flex items-center gap-2 text-sm font-semibold ink-1">
            <Lock className="w-4 h-4 ink-2" />
            Enter Terminal PIN to browse server filesystems
          </div>
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="PIN"
              autoFocus
              className="rounded-xl bg-white/8 px-3 py-1.5 text-sm ink-1 border border-white/15 focus:outline-none focus:border-white/40"
            />
            <button
              type="submit"
              className="liquid-pill rounded-xl px-4 py-1.5 text-sm font-medium ink-1 cursor-pointer"
            >
              Unlock
            </button>
          </div>
          {pinError && <p className="text-xs text-rose-300">{pinError}</p>}
        </form>
      ) : (
        <>
          {/* Quick-jump Bookmarks + Path Bar */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {quickPaths.map((item) => {
                const active = activeResolvedPath === item.path;
                return (
                  <button
                    key={`${item.label}-${item.path}`}
                    type="button"
                    title={item.label !== item.path ? `Host path: ${privacy.redactPath(item.path)}` : undefined}
                    onClick={() => navigateToPath(item.path)}
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium border transition cursor-pointer ${
                      active ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                    }`}
                  >
                    {item.label.startsWith('Home') ? (
                      <Home className="w-3 h-3" />
                    ) : item.isMount ? (
                      <HardDrive className="w-3 h-3" />
                    ) : (
                      <Folder className="w-3 h-3" />
                    )}
                    <span className="font-mono">{privacy.redactPath(item.label)}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="surface-chip flex flex-1 min-w-[240px] items-center gap-1.5 rounded-2xl px-2.5 py-1.5">
                <button
                  type="button"
                  disabled={!listing?.parentPath || listing.serverId !== activeServerId || listLoading}
                  onClick={() => {
                    if (listing?.parentPath) navigateToPath(listing.parentPath);
                  }}
                  title="Parent directory"
                  className="rounded-lg p-1 ink-2 hover:ink-1 hover:bg-white/10 disabled:opacity-35 cursor-pointer disabled:cursor-default"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>

                {editingPath ? (
                  <form
                    className="flex flex-1 items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      navigateToPath(pathDraft.trim() || '~');
                    }}
                  >
                    <input
                      type="text"
                      autoFocus
                      value={pathDraft}
                      onChange={(e) => setPathDraft(e.target.value)}
                      onBlur={() => setEditingPath(false)}
                      className="w-full bg-transparent font-mono text-xs ink-1 focus:outline-none"
                    />
                  </form>
                ) : (
                  <div className="flex flex-1 items-center gap-0.5 overflow-x-auto font-mono text-xs">
                    {breadcrumbs.map((crumb, idx) => (
                      <React.Fragment key={crumb.path}>
                        {idx > 1 && <span className="ink-3 px-0.5">/</span>}
                        <button
                          type="button"
                          onClick={() => navigateToPath(crumb.path)}
                          className={`rounded-md px-1.5 py-0.5 transition cursor-pointer shrink-0 ${
                            idx === breadcrumbs.length - 1
                              ? 'ink-1 font-semibold bg-white/8'
                              : 'ink-2 hover:ink-1 hover:bg-white/6'
                          }`}
                        >
                          {privacy.redactPath(crumb.label)}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setPathDraft(activeResolvedPath);
                    setEditingPath((v) => !v);
                  }}
                  title="Type a path directly"
                  className="rounded-lg p-1 ink-3 hover:ink-1 hover:bg-white/10 cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
                  <input
                    type="text"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    placeholder="Filter folder..."
                    className="surface-chip w-36 sm:w-44 rounded-2xl pl-8 pr-2.5 py-1.5 text-xs ink-1 placeholder:text-zinc-500 focus:outline-none focus:border-white/30"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setShowHidden((s) => !s)}
                  title={showHidden ? 'Hide dotfiles' : 'Show dotfiles'}
                  className={`rounded-xl px-2.5 py-1.5 text-xs border transition inline-flex items-center gap-1 cursor-pointer ${
                    showHidden ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                  }`}
                >
                  {showHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  <span className="hidden sm:inline">Hidden</span>
                </button>

                {canUpload && (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void uploadFiles(e.target.files);
                        }
                      }}
                    />
                    <button
                      type="button"
                      disabled={uploading || listLoading}
                      onClick={() => fileInputRef.current?.click()}
                      title={`Upload file(s) to ${privacy.redactPath(activeResolvedPath)}`}
                      className="liquid-pill inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                    >
                      <Upload className={`w-3.5 h-3.5 ${uploading ? 'animate-pulse' : ''}`} />
                      <span className="hidden sm:inline">{uploading ? 'Uploading...' : 'Upload'}</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => setRefreshNonce((n) => n + 1)}
                  title="Refresh directory"
                  className="surface-chip rounded-xl p-1.5 ink-2 hover:ink-1 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${listLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>
          </div>

          {uploadStatus && (
            <div className="pill-ok flex items-center gap-2 rounded-2xl border px-3.5 py-2 text-xs">
              <Upload className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{privacy.redactPath(uploadStatus)}</span>
            </div>
          )}

          {listError && (
            <div className="pill-err flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2 text-xs">
              <span className="inline-flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{listError}</span>
              </span>
              <button
                type="button"
                onClick={() => setRefreshNonce((n) => n + 1)}
                className="liquid-pill inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium cursor-pointer shrink-0"
              >
                <RefreshCw className="w-3 h-3" /> Retry
              </button>
            </div>
          )}

          {/* Dual Pane: Directory Tree + File Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
            {/* Directory Listing */}
            <div
              onDragOver={(e) => {
                if (!canUpload || !e.dataTransfer?.types?.includes('Files')) return;
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                if (!canUpload) return;
                e.preventDefault();
                setDragActive(false);
                if (e.dataTransfer.files?.length) {
                  void uploadFiles(e.dataTransfer.files);
                }
              }}
              className={`liquid-glass-subtle lg:col-span-5 flex flex-col overflow-hidden rounded-2xl h-[310px] sm:h-[400px] lg:h-[calc(100vh-250px)] lg:min-h-[440px] transition ${
                dragActive ? 'ring-2 ring-sky-400/70 border-sky-400/50 bg-sky-500/[0.06]' : ''
              }`}
            >
              <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2 text-[11px] ink-3">
                <span>
                  {dragActive
                    ? 'Drop files here to upload'
                    : `${visibleEntries.length} item${visibleEntries.length === 1 ? '' : 's'}${
                        canUpload ? ' · drop to upload' : ''
                      }`}
                </span>
                <span className="font-mono uppercase">
                  {listing?.serverId === activeServerId ? listing.source : 'connecting'}
                </span>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-white/[0.05]">
                {listLoading && visibleEntries.length === 0 ? (
                  <div className="p-6 text-center text-xs ink-3">Loading directory...</div>
                ) : visibleEntries.length === 0 ? (
                  <div className="p-6 text-center text-xs ink-3">
                    {filterText ? 'No matching files in this directory.' : 'Directory is empty.'}
                  </div>
                ) : (
                  visibleEntries.map((entry) => {
                    const isDir = entry.kind === 'dir' || Boolean(entry.isDir);
                    const isSelected = selectedFile?.path === entry.path;
                    const ext = getExt(entry.name);
                    const isImg = IMAGE_EXTS.has(ext);
                    const isCode = CODE_EXTS.has(ext);

                    return (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => void openEntry(entry)}
                        className={`flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left transition cursor-pointer ${
                          isSelected
                            ? 'bg-white/[0.09] ink-1'
                            : 'hover:bg-white/[0.04] ink-1'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isDir ? (
                            <Folder className="w-4 h-4 text-[#8ab4e8] shrink-0" />
                          ) : isImg ? (
                            <FileImage className="w-4 h-4 text-[#7ac4a5] shrink-0" />
                          ) : isCode ? (
                            <FileCode2 className="w-4 h-4 text-[#d8b56b] shrink-0" />
                          ) : (
                            <FileIcon className="w-4 h-4 ink-3 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-xs font-medium">
                              {entry.name}
                              {entry.linkTarget ? (
                                <span className="ml-1.5 font-mono text-[10px] ink-3">
                                  → {entry.linkTarget}
                                </span>
                              ) : null}
                            </div>
                            {entry.permissions && (
                              <div className="font-mono text-[10px] ink-3">{entry.permissions}</div>
                            )}
                          </div>
                        </div>

                        <span className="shrink-0 font-mono text-[11px] ink-3">
                          {isDir ? 'dir' : formatBytes(entry.size)}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* File Content Viewer (hidden on < lg when empty; opens as slide-over sheet when a file is opened on mobile) */}
            <div
              onClick={() => {
                if (typeof window !== 'undefined' && window.innerWidth < 1024) {
                  setSelectedFile(null);
                  setFileError(null);
                }
              }}
              className={
                !selectedFile && !fileLoading && !fileError
                  ? 'hidden lg:flex lg:col-span-7 flex-col overflow-hidden rounded-2xl liquid-glass-subtle lg:h-[calc(100vh-250px)] lg:min-h-[440px]'
                  : 'fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-sm p-2 sm:p-6 lg:static lg:inset-auto lg:z-auto lg:flex lg:items-stretch lg:bg-transparent lg:backdrop-blur-none lg:p-0 lg:col-span-7'
              }
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className={
                  !selectedFile && !fileLoading && !fileError
                    ? 'flex flex-1 flex-col overflow-hidden'
                    : 'liquid-glass flex w-full max-w-2xl lg:max-w-none flex-col overflow-hidden rounded-3xl lg:rounded-2xl h-[82dvh] sm:h-[78dvh] lg:h-[calc(100vh-250px)] lg:min-h-[440px] shadow-2xl lg:shadow-none border border-white/15 lg:border-white/[0.08]'
                }
              >
              {!selectedFile && !fileLoading && !fileError ? (
                <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                  <FolderOpen className="w-8 h-8 ink-3 mb-2" />
                  <p className="text-xs font-medium ink-2">Select a file to inspect its contents</p>
                  <p className="mt-1 text-[11px] ink-3">
                    Supports text, YAML/JSON configs, logs, scripts, and raster image previews
                  </p>
                </div>
              ) : fileLoading ? (
                <div className="flex flex-1 flex-col overflow-hidden">
                  <div className="flex items-center justify-between border-b border-white/10 px-3.5 py-2.5 lg:hidden">
                    <span className="text-xs font-medium ink-2">Loading file...</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFile(null);
                        setFileError(null);
                      }}
                      className="rounded-lg p-1.5 ink-2 hover:bg-white/10 hover:ink-1 cursor-pointer"
                      aria-label="Close preview"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex flex-1 items-center justify-center text-xs ink-3">
                    Reading file...
                  </div>
                </div>
              ) : fileError ? (
                <div className="p-4 space-y-3">
                  <div className="flex items-center justify-between lg:hidden">
                    <span className="text-xs font-semibold ink-1">Preview Error</span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFile(null);
                        setFileError(null);
                      }}
                      className="rounded-lg p-1.5 ink-2 hover:bg-white/10 hover:ink-1 cursor-pointer"
                      aria-label="Close preview"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="pill-err rounded-xl border px-3.5 py-2.5 text-xs">{fileError}</div>
                </div>
              ) : selectedFile ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2 bg-[#121215]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-mono text-xs font-semibold ink-1">
                          {selectedFile.name}
                        </span>
                        <span className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[10px] ink-3">
                          {formatBytes(selectedFile.size)}
                        </span>
                        {selectedFile.truncated && (
                          <span className="pill-warn rounded-md border px-1.5 py-0.5 text-[10px]">
                            Preview capped at 256 KB
                          </span>
                        )}
                      </div>
                      <p className="truncate font-mono text-[10px] ink-3">
                        {privacy.redactPath(normalizeDisplayMountPath(selectedFile.path, hostFsPrefix))}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void copyText('path', selectedFile.path)}
                        className="surface-chip inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] ink-2 hover:ink-1 cursor-pointer"
                        title="Copy full path"
                      >
                        {copiedKey === 'path' ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        Path
                      </button>

                      {!selectedFile.isBinary && selectedFile.content !== undefined && (
                        <>
                          <button
                            type="button"
                            onClick={() => setWordWrap((w) => !w)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] border cursor-pointer ${
                              wordWrap ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                            }`}
                            title="Toggle word wrap"
                          >
                            <WrapText className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void copyText('content', selectedFile.content!)}
                            className="surface-chip inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] ink-2 hover:ink-1 cursor-pointer"
                            title="Copy file contents"
                          >
                            {copiedKey === 'content' ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Copy
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        disabled={downloading}
                        onClick={() => void handleDownload()}
                        className="liquid-pill inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        {downloading ? 'Saving...' : 'Download'}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFile(null);
                          setFileError(null);
                        }}
                        className="lg:hidden rounded-lg p-1.5 ink-2 hover:bg-white/10 hover:ink-1 cursor-pointer"
                        aria-label="Close file preview"
                        title="Close preview"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 overflow-auto bg-[#0c0c0e]">
                    {selectedFile.tooLargeToPreview ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center">
                        <AlertTriangle className="w-8 h-8 text-amber-400" />
                        <p className="text-xs font-semibold ink-1">
                          File too large to preview inline ({formatBytes(selectedFile.size)})
                        </p>
                        <p className="text-[11px] ink-3">
                          Preview limit is {formatBytes(selectedFile.previewLimitBytes || 2 * 1024 * 1024)} to keep the browser responsive.
                        </p>
                        <button
                          type="button"
                          onClick={() => void handleDownload()}
                          className="liquid-pill mt-1 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" /> Download ({formatBytes(selectedFile.size)})
                        </button>
                      </div>
                    ) : (selectedFile.isSensitive || isSensitiveFilenameClient(selectedFile.name)) &&
                      !revealedPaths.has(`${activeServerId}:${selectedFile.path}`) ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2.5 p-6 text-center">
                        <ShieldAlert className="w-8 h-8 text-amber-400" />
                        <p className="text-xs font-semibold ink-1">
                          Sensitive file detected ({selectedFile.name})
                        </p>
                        <p className="max-w-sm text-[11px] ink-3">
                          This file may contain secrets, SSH keys, or credentials. Confirm before rendering its contents on screen.
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            setRevealedPaths((prev) => {
                              const next = new Set(prev);
                              next.add(`${activeServerId}:${selectedFile.path}`);
                              return next;
                            })
                          }
                          className="liquid-pill mt-1 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" /> Reveal Contents
                        </button>
                      </div>
                    ) : selectedFile.isImage ? (
                      <div className="flex h-full items-center justify-center p-4">
                        {imageObjectUrl ? (
                          <img
                            src={imageObjectUrl}
                            alt={selectedFile.name}
                            className="max-h-full max-w-full rounded-lg border border-white/10 object-contain"
                          />
                        ) : (
                          <span className="text-xs ink-3">Loading image preview...</span>
                        )}
                      </div>
                    ) : selectedFile.isBinary ? (
                      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                        <FileIcon className="w-8 h-8 ink-3" />
                        <p className="text-xs font-medium ink-2">
                          Binary file ({selectedFile.mimeType}) — inline text preview unavailable
                        </p>
                        <button
                          type="button"
                          onClick={() => void handleDownload()}
                          className="liquid-pill mt-1 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" /> Download ({formatBytes(selectedFile.size)})
                        </button>
                      </div>
                    ) : (
                      <pre
                        className={`p-3 font-mono text-[11.5px] leading-relaxed text-zinc-200 ${
                          wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                        }`}
                      >
                        {privacy.enabled
                          ? privacy.redactText(selectedFile.content || '(empty file)')
                          : selectedFile.content || '(empty file)'}
                      </pre>
                    )}
                  </div>
                </>
              ) : null}
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
