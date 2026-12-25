import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronRight,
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

interface UploadConflict {
  serverId: string;
  dir: string;
  files: File[];
}

function describeUploadConflict(conflict: UploadConflict): string {
  const names = conflict.files.map((f) => f.name);
  if (names.length === 1) return `${names[0]} already exists in ${conflict.dir}.`;
  const shown = names.slice(0, 3).join(', ');
  const more = names.length > 3 ? ` and ${names.length - 3} more` : '';
  return `${names.length} files already exist in ${conflict.dir}: ${shown}${more}.`;
}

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
  const [sortMode, setSortMode] = useState<'name' | 'size'>('name');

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
  const [uploadConflict, setUploadConflict] = useState<UploadConflict | null>(null);
  const keepExistingRef = useRef<HTMLButtonElement | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const previewSheetRef = useRef<HTMLDivElement | null>(null);
  const previewAnimCleanupRef = useRef<(() => void) | null>(null);
  const previewDismissingRef = useRef(false);
  const previewDragRef = useRef<{
    startY: number;
    pointerId: number;
    samples: Array<{ y: number; t: number }>;
  } | null>(null);
  const [isCompactViewer, setIsCompactViewer] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canUpload = !readOnly && !staticMode && !demoMode;
  const visibleConflict = uploadConflict && uploadConflict.serverId === activeServerId ? uploadConflict : null;

  useEffect(() => {
    return () => {
      previewAnimCleanupRef.current?.();
      previewAnimCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (visibleConflict) keepExistingRef.current?.focus();
  }, [visibleConflict]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 1023px)');
    const sync = () => setIsCompactViewer(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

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
    if (staticMode || !selectedFile?.isImage || !activeServerId) {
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
  }, [staticMode, selectedFile?.path, selectedFile?.isImage, activeServerId, buildHeaders]);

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
    if (staticMode) {
      if (!selectedFile.isBinary && typeof selectedFile.content === 'string') {
        const blob = new Blob([selectedFile.content], {
          type: selectedFile.mimeType || 'text/plain; charset=utf-8',
        });
        const href = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = href;
        a.download = selectedFile.name;
        a.click();
        URL.revokeObjectURL(href);
      } else {
        setFileError('Binary file download is unavailable in the static browser demo.');
      }
      return;
    }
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

  const uploadFiles = async (
    fileList: FileList | File[],
    options: { overwrite?: boolean; serverId?: string; dir?: string } = {},
  ) => {
    const files = Array.from(fileList);
    const serverId = options.serverId ?? activeServerId;
    if (!serverId || files.length === 0) return;
    if (!canUpload) {
      setListError(readOnly ? 'File uploads are disabled in READ_ONLY mode' : 'File uploads are disabled in Demo Mode');
      return;
    }
    const targetDir = options.dir ?? (listing?.serverId === serverId ? listing.path : location.path);
    setUploading(true);
    setListError(null);
    setUploadStatus(null);
    setUploadConflict(null);
    let uploadedCount = 0;
    let lastUploaded = '';
    const conflicts: File[] = [];

    try {
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        setUploadStatus(`Uploading ${f.name} (${i + 1}/${files.length})...`);
        const params = new URLSearchParams({
          serverId,
          path: targetDir || '~',
          filename: f.name,
        });
        if (options.overwrite) params.set('overwrite', '1');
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
        const payload = (await res.json().catch(() => ({}))) as { error?: string; code?: string; size?: number };
        if (res.status === 409 && payload.code === 'ERR_FILE_EXISTS' && !options.overwrite) {
          conflicts.push(f);
          continue;
        }
        if (!res.ok) {
          throw new Error(payload.error || `Upload failed for ${f.name} (${res.status})`);
        }
        uploadedCount++;
        lastUploaded = f.name;
      }
      if (conflicts.length > 0) {
        setUploadConflict({ serverId, dir: targetDir || '~', files: conflicts });
      }
      if (uploadedCount === 0) {
        setUploadStatus(null);
        return;
      }
      setUploadStatus(
        uploadedCount === 1
          ? `Uploaded ${lastUploaded} to ${targetDir}`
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
    const filtered = listing.entries.filter((entry) => {
      if (!showHidden && entry.name.startsWith('.')) return false;
      if (q && !entry.name.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...filtered].sort((a, b) => {
      const aDir = a.kind === 'dir' || Boolean(a.isDir);
      const bDir = b.kind === 'dir' || Boolean(b.isDir);
      if (aDir !== bDir) return aDir ? -1 : 1;
      if (sortMode === 'size' && !aDir && !bDir) {
        const diff = (b.size || 0) - (a.size || 0);
        if (diff !== 0) return diff;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [listing, activeServerId, showHidden, filterText, sortMode]);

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

  const selectHost = (serverId: string) => {
    setListing(null);
    setSelectedFile(null);
    setFileError(null);
    setListError(null);
    setFilterText('');
    setLocation({ serverId, path: '~' });
    setPathDraft('~');
    onSelectServer(serverId);
  };

  const clearPreviewSheetAnim = () => {
    previewAnimCleanupRef.current?.();
    previewAnimCleanupRef.current = null;
  };

  const resetPreviewSheetStyles = () => {
    const sheet = previewSheetRef.current;
    if (sheet) {
      sheet.style.transition = '';
      sheet.style.transform = '';
    }
  };

  const closePreview = () => {
    clearPreviewSheetAnim();
    previewDragRef.current = null;
    previewDismissingRef.current = false;
    resetPreviewSheetStyles();
    setSelectedFile(null);
    setFileError(null);
  };

  const prefersReducedMotion = () =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const snapPreviewBack = () => {
    clearPreviewSheetAnim();
    const sheet = previewSheetRef.current;
    if (!sheet) return;
    if (prefersReducedMotion()) {
      resetPreviewSheetStyles();
      return;
    }
    sheet.style.transition = 'transform 260ms var(--ease-drawer)';
    sheet.style.transform = 'translate3d(0, 0, 0)';
    let done = false;
    const cleanup = () => {
      done = true;
      sheet.removeEventListener('transitionend', onEnd);
      window.clearTimeout(fallbackTimer);
    };
    const finish = () => {
      if (done) return;
      cleanup();
      if (previewAnimCleanupRef.current === cleanup) {
        previewAnimCleanupRef.current = null;
      }
      if (!previewDragRef.current && !previewDismissingRef.current) {
        resetPreviewSheetStyles();
      }
    };
    const onEnd = (ev: TransitionEvent) => {
      if (ev.target === sheet && ev.propertyName === 'transform') finish();
    };
    sheet.addEventListener('transitionend', onEnd);
    const fallbackTimer = window.setTimeout(finish, 300);
    previewAnimCleanupRef.current = cleanup;
  };

  const dismissPreviewWithSlide = () => {
    clearPreviewSheetAnim();
    const sheet = previewSheetRef.current;
    if (!sheet || prefersReducedMotion()) {
      closePreview();
      return;
    }
    previewDismissingRef.current = true;
    sheet.style.transition = 'transform 220ms var(--ease-drawer)';
    sheet.style.transform = 'translate3d(0, 100%, 0)';
    let done = false;
    const cleanup = () => {
      done = true;
      sheet.removeEventListener('transitionend', onEnd);
      window.clearTimeout(fallbackTimer);
    };
    const finish = () => {
      if (done) return;
      cleanup();
      if (previewAnimCleanupRef.current === cleanup) {
        previewAnimCleanupRef.current = null;
      }
      closePreview();
    };
    const onEnd = (ev: TransitionEvent) => {
      if (ev.target === sheet && ev.propertyName === 'transform') finish();
    };
    sheet.addEventListener('transitionend', onEnd);
    const fallbackTimer = window.setTimeout(finish, 260);
    previewAnimCleanupRef.current = cleanup;
  };

  const handlePreviewDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024) return;
    if (previewDismissingRef.current) return;
    if ((e.target as HTMLElement).closest('button, a, input, select')) return;
    clearPreviewSheetAnim();
    e.currentTarget.setPointerCapture(e.pointerId);
    const now = performance.now();
    previewDragRef.current = {
      startY: e.clientY,
      pointerId: e.pointerId,
      samples: [{ y: e.clientY, t: now }],
    };
    if (previewSheetRef.current) {
      previewSheetRef.current.style.transition = 'none';
    }
  };

  const handlePreviewDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = previewDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const now = performance.now();
    drag.samples.push({ y: e.clientY, t: now });
    if (drag.samples.length > 3) drag.samples.shift();
    const dy = e.clientY - drag.startY;
    const offset = dy < 0 ? ((dy * 120) / (120 + Math.abs(dy) * 0.55)) * 0.35 : dy;
    const sheet = previewSheetRef.current;
    if (sheet) {
      sheet.style.transition = 'none';
      sheet.style.transform = `translate3d(0, ${offset}px, 0)`;
    }
  };

  const handlePreviewDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = previewDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    previewDragRef.current = null;
    if (e.type === 'pointercancel') {
      snapPreviewBack();
      return;
    }
    const now = performance.now();
    const dy = e.clientY - drag.startY;
    const lastSample = drag.samples[drag.samples.length - 1];
    let velocity = 0;
    if (!lastSample || now - lastSample.t <= 120) {
      if (!lastSample || lastSample.y !== e.clientY) {
        drag.samples.push({ y: e.clientY, t: now });
        if (drag.samples.length > 3) drag.samples.shift();
      }
      const first = drag.samples[0];
      const latest = drag.samples[drag.samples.length - 1];
      if (first && latest && latest.t > first.t) {
        velocity = (latest.y - first.y) / (latest.t - first.t);
      }
    }
    if (dy > 110 || velocity > 0.45) {
      dismissPreviewWithSlide();
    } else {
      snapPreviewBack();
    }
  };

  const selectedFileExt = selectedFile ? getExt(selectedFile.name).replace('.', '').toUpperCase() : '';
  const selectedContentText = selectedFile
    ? privacy.enabled
      ? privacy.redactText(selectedFile.content || '(empty file)')
      : selectedFile.content || '(empty file)'
    : '';
  const previewLines =
    selectedFile && !selectedFile.isBinary && !selectedFile.isImage && !selectedFile.tooLargeToPreview
      ? selectedContentText.split('\n')
      : [];
  const showLineNumbers = previewLines.length > 0 && previewLines.length <= 2500;

  return (
    <section className="liquid-glass rounded-3xl overflow-hidden flex flex-col">
      {/* Unified Finder Window Toolbar */}
      <header className="flex items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--surface-panel-header)] backdrop-blur-md px-3.5 py-2.5 sm:px-4 sm:py-3">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span
            className="brand-tile flex h-10 w-10 shrink-0 items-center justify-center"
            style={{ ['--brand-tint' as string]: '#6b9bd2' }}
          >
            <FolderOpen className="h-5 w-5 text-white" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="hidden lg:block text-base font-semibold tracking-tight ink-1 truncate">Files</h2>
            <p className="text-xs lg:text-[11px] font-medium lg:font-normal ink-1 lg:ink-3 truncate font-mono">
              {privacy.redactHostName(activeServer.id, activeServer.name)} · {privacy.redactPath(activeResolvedPath)}
            </p>
          </div>
        </div>

        {/* Window Utility Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setSortMode((s) => (s === 'name' ? 'size' : 'name'))}
            title={sortMode === 'name' ? 'Sorting A–Z (tap to sort by size)' : 'Sorting by size (tap to sort A–Z)'}
            className="surface-chip inline-flex min-h-[32px] items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-medium ink-2 hover:ink-1 cursor-pointer"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{sortMode === 'name' ? 'Name' : 'Size'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowHidden((s) => !s)}
            title={showHidden ? 'Hide dotfiles' : 'Show dotfiles'}
            aria-pressed={showHidden}
            className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs border transition cursor-pointer ${
              showHidden ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
            }`}
          >
            {showHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">Dotfiles</span>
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
                className="liquid-pill inline-flex min-h-[32px] items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-medium cursor-pointer disabled:opacity-50"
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
            aria-label="Refresh directory"
            className="surface-chip inline-flex h-8 w-8 items-center justify-center rounded-xl ink-2 hover:ink-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${listLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </header>

      {pinRequired && !unlocked ? (
        <form
          onSubmit={verifyPin}
          className="flex flex-col items-center justify-center gap-3 p-10 text-center"
        >
          <div className="surface-chip flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--surface-border)]">
            <Lock className="w-5 h-5 ink-1" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold ink-1">Filesystem Access Locked</p>
            <p className="text-xs ink-3">Enter your Terminal PIN to browse host directories over SFTP.</p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="password"
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="PIN"
              aria-label="File explorer PIN"
              inputMode="numeric"
              className="surface-chip w-32 rounded-xl px-3 py-2 text-sm ink-1 text-center focus:outline-none focus:border-[var(--surface-border-strong)]"
            />
            <button
              type="submit"
              className="liquid-pill min-h-[38px] rounded-xl px-4 py-2 text-xs font-semibold ink-1 cursor-pointer"
            >
              Unlock
            </button>
          </div>
          {pinError && <p className="text-xs text-rose-400">{privacy.redactText(pinError)}</p>}
        </form>
      ) : (
        <>
          {/* Compact Mobile Host & Places Strips (lg+ uses dedicated Finder Sidebar below) */}
          <div className="lg:hidden border-b border-[var(--surface-border)] bg-[var(--surface-subcard)] px-3.5 py-2 space-y-2">
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none">
              {servers.map((srv) => {
                const active = srv.id === activeServer.id;
                const online = hosts[srv.id]?.online;
                return (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => selectHost(srv.id)}
                    className={`inline-flex min-h-[32px] items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition cursor-pointer shrink-0 whitespace-nowrap ${
                      active ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        online ? 'bg-emerald-400' : 'bg-rose-400'
                      }`}
                    />
                    <span>{privacy.redactHostName(srv.id, srv.name)}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none">
              {quickPaths.map((item) => {
                const active = activeResolvedPath === item.path;
                return (
                  <button
                    key={`${item.label}-${item.path}`}
                    type="button"
                    title={item.label !== item.path ? `Host path: ${privacy.redactPath(item.path)}` : undefined}
                    onClick={() => navigateToPath(item.path)}
                    className={`inline-flex min-h-[28px] items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium border transition cursor-pointer shrink-0 whitespace-nowrap ${
                      active
                        ? 'badge-sky'
                        : 'border-[var(--surface-border)] bg-[var(--surface-chip)] ink-2 hover:ink-1'
                    }`}
                  >
                    {item.label.startsWith('Home') ? (
                      <Home className="w-3 h-3 shrink-0" />
                    ) : item.isMount ? (
                      <HardDrive className="w-3 h-3 shrink-0" />
                    ) : (
                      <Folder className="w-3 h-3 shrink-0" />
                    )}
                    <span className="font-mono">{privacy.redactPath(item.label)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Unified Breadcrumb Path & Filter Strip */}
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 border-b border-[var(--surface-border)] px-3.5 py-2 sm:px-4">
            <div className="surface-chip flex flex-1 min-w-0 items-center gap-1 rounded-2xl px-2 py-1">
              <button
                type="button"
                disabled={!listing?.parentPath || listing.serverId !== activeServerId || listLoading}
                onClick={() => {
                  if (listing?.parentPath) navigateToPath(listing.parentPath);
                }}
                title="Parent directory"
                aria-label="Go to parent directory"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl ink-2 hover:ink-1 hover:bg-[var(--surface-chip-hover)] disabled:opacity-35 cursor-pointer disabled:cursor-default"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>

              {editingPath ? (
                <form
                  className="flex flex-1 items-center gap-1.5 px-1"
                  onSubmit={(e) => {
                    e.preventDefault();
                    navigateToPath(pathDraft.trim() || '~');
                  }}
                >
                  <input
                    type="text"
                    autoFocus
                    value={pathDraft}
                    aria-label="Folder path"
                    onChange={(e) => setPathDraft(e.target.value)}
                    onBlur={() => setEditingPath(false)}
                    className="w-full bg-transparent font-mono text-xs ink-1 focus:outline-none"
                  />
                </form>
              ) : (
                <div className="flex flex-1 items-center gap-0.5 overflow-x-auto scrollbar-none font-mono text-xs">
                  {breadcrumbs.map((crumb, idx) => (
                    <React.Fragment key={crumb.path}>
                      {idx > 1 && <ChevronRight className="w-3 h-3 ink-3 shrink-0" />}
                      <button
                        type="button"
                        onClick={() => navigateToPath(crumb.path)}
                        className={`min-w-6 rounded-lg px-1.5 py-1 transition cursor-pointer shrink-0 ${
                          idx === breadcrumbs.length - 1
                            ? 'ink-1 font-semibold bg-[var(--surface-pill)]'
                            : 'ink-2 hover:ink-1 hover:bg-[var(--surface-chip-hover)]'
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
                aria-label="Edit path"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-xl ink-3 hover:ink-1 hover:bg-[var(--surface-chip-hover)] cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="relative w-full sm:w-56 shrink-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 ink-3" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter folder..."
                aria-label="Filter this folder"
                className="surface-chip w-full rounded-2xl pl-8 pr-8 py-1.5 text-xs ink-1 placeholder:text-zinc-500 focus:outline-none focus:border-[var(--surface-border-strong)]"
              />
              {filterText && (
                <button
                  type="button"
                  onClick={() => setFilterText('')}
                  aria-label="Clear filter"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 ink-3 hover:ink-1 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {(uploadStatus || listError || visibleConflict) && (
            <div className="px-3.5 sm:px-4 pt-3 space-y-2">
              {uploadStatus && (
                <div className="pill-ok flex items-center gap-2 rounded-2xl border px-3.5 py-2 text-xs">
                  <Upload className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{privacy.redactPath(uploadStatus)}</span>
                </div>
              )}

              {visibleConflict && (
                <div
                  role="group"
                  aria-labelledby="upload-conflict-message"
                  className="pill-warn flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2 text-xs"
                >
                  <span id="upload-conflict-message" role="alert" className="inline-flex items-center gap-2 min-w-0">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="min-w-0 break-words">
                      {describeUploadConflict({ ...visibleConflict, dir: privacy.redactPath(visibleConflict.dir) })}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 shrink-0">
                    <button
                      ref={keepExistingRef}
                      type="button"
                      onClick={() => setUploadConflict(null)}
                      className="liquid-pill inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                    >
                      Keep existing
                    </button>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() =>
                        void uploadFiles(visibleConflict.files, {
                          overwrite: true,
                          serverId: visibleConflict.serverId,
                          dir: visibleConflict.dir,
                        })
                      }
                      className="liquid-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Upload className="w-3 h-3" />
                      {visibleConflict.files.length === 1 ? 'Replace' : `Replace ${visibleConflict.files.length}`}
                    </button>
                  </span>
                </div>
              )}

              {listError && (
                <div className="pill-err flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2 text-xs">
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{privacy.redactText(listError)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setRefreshNonce((n) => n + 1)}
                    className="liquid-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium cursor-pointer shrink-0"
                  >
                    <RefreshCw className="w-3 h-3" /> Retry
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Unified Finder Window Workspace: Sidebar (lg+) + Directory Browser + Preview Pane */}
          <div className="grid grid-cols-1 lg:grid-cols-12 min-h-0">
            {/* Desktop Finder Sidebar (Locations & Quick Places) */}
            <aside
              aria-label="Finder locations and bookmarks"
              className="hidden lg:flex lg:col-span-3 xl:col-span-2 flex-col border-r border-[var(--surface-border)] bg-[var(--surface-panel-header)] p-3 space-y-5 overflow-y-auto scroll-pane lg:h-[calc(100dvh-235px)] lg:min-h-[480px]"
            >
              <div>
                <p className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-widest ink-3">
                  Locations
                </p>
                <div className="space-y-1">
                  {servers.map((srv) => {
                    const active = srv.id === activeServer.id;
                    const online = hosts[srv.id]?.online;
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        onClick={() => selectHost(srv.id)}
                        className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                          active
                            ? 'liquid-pill font-semibold ink-1'
                            : 'ink-2 hover:bg-[var(--surface-chip-hover)] hover:ink-1'
                        }`}
                      >
                        <Server className="w-3.5 h-3.5 shrink-0 opacity-85" />
                        <span className="truncate flex-1">{privacy.redactHostName(srv.id, srv.name)}</span>
                        <span
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                            online ? 'bg-emerald-400' : 'bg-rose-400'
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-widest ink-3">
                  Places & Mounts
                </p>
                <div className="space-y-1">
                  {quickPaths.map((item) => {
                    const active = activeResolvedPath === item.path;
                    return (
                      <button
                        key={`${item.label}-${item.path}`}
                        type="button"
                        title={item.label !== item.path ? `Host path: ${privacy.redactPath(item.path)}` : undefined}
                        onClick={() => navigateToPath(item.path)}
                        className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                          active
                            ? 'badge-sky border font-semibold'
                            : 'ink-2 hover:bg-[var(--surface-chip-hover)] hover:ink-1'
                        }`}
                      >
                        {item.label.startsWith('Home') ? (
                          <Home className="w-3.5 h-3.5 shrink-0" />
                        ) : item.isMount ? (
                          <HardDrive className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <Folder className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate font-mono text-[11px]">
                          {privacy.redactPath(item.label)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </aside>

            {/* Directory Listing Pane */}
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
              className={`lg:col-span-4 xl:col-span-4 flex flex-col overflow-hidden h-[430px] sm:h-[460px] lg:h-[calc(100dvh-235px)] lg:min-h-[480px] lg:border-r border-[var(--surface-border)] transition ${
                dragActive ? 'ring-2 ring-inset ring-sky-400/70 bg-sky-500/[0.06]' : ''
              }`}
            >
              <div className="flex items-center justify-between border-b border-[var(--surface-border)] bg-[var(--surface-subcard)] px-3.5 py-2 text-[11px] ink-3">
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

              <div className="scroll-pane flex-1 overflow-y-auto divide-y divide-[var(--surface-border)]">
                {listLoading && visibleEntries.length === 0 ? (
                  <div className="p-8 text-center text-xs ink-3">Loading directory...</div>
                ) : visibleEntries.length === 0 ? (
                  <div className="p-8 text-center text-xs ink-3">
                    {filterText ? 'No matching files in this directory.' : 'Directory is empty.'}
                  </div>
                ) : (
                  visibleEntries.map((entry) => {
                    const isDir = entry.kind === 'dir' || Boolean(entry.isDir);
                    const isSelected = selectedFile?.path === entry.path;
                    const ext = getExt(entry.name);
                    const isImg = IMAGE_EXTS.has(ext);
                    const isCode = CODE_EXTS.has(ext);
                    const isSensitive = !isDir && isSensitiveFilenameClient(entry.name);

                    const badgeTone = isDir
                      ? 'badge-sky border'
                      : isImg
                        ? 'pill-ok border'
                        : isCode
                          ? 'badge-amber border'
                          : 'surface-chip border border-[var(--surface-border)]';

                    return (
                      <button
                        key={entry.path}
                        type="button"
                        onClick={() => void openEntry(entry)}
                        className={`group flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left transition cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--surface-pill)] ink-1 shadow-[inset_2px_0_0_0_#6b9bd2]'
                            : 'hover:bg-[var(--surface-chip)] ink-1'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl motion-safe:transition-transform motion-safe:duration-200 [@media(hover:hover)_and_(pointer:fine)]:motion-safe:group-hover:scale-105 ${badgeTone}`}
                          >
                            {isDir ? (
                              <Folder className="w-4 h-4" />
                            ) : isImg ? (
                              <FileImage className="w-4 h-4" />
                            ) : isCode ? (
                              <FileCode2 className="w-4 h-4" />
                            ) : (
                              <FileIcon className="w-4 h-4 ink-2" />
                            )}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="truncate text-[13px] font-medium ink-1">
                                {privacy.redactText(entry.name)}
                              </span>
                              {isSensitive && (
                                <Lock
                                  className="w-3 h-3 text-amber-400 shrink-0"
                                  aria-label="Sensitive file"
                                />
                              )}
                              {entry.linkTarget && (
                                <span className="truncate font-mono text-[10px] ink-3">
                                  → {privacy.redactPath(entry.linkTarget)}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 font-mono text-[10.5px] ink-3">
                              {entry.permissions && <span>{entry.permissions}</span>}
                              {!isDir && ext && (
                                <span className="uppercase">{ext.slice(1)}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 font-mono text-[11px] ink-3 tabular-nums">
                          <span>{isDir ? 'Folder' : formatBytes(entry.size)}</span>
                          {isDir && <ChevronRight className="w-3.5 h-3.5 opacity-60" />}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* File Content Viewer (Desktop QuickLook pane + Mobile swipe-down Portal sheet) */}
            {(() => {
              const hasActivePreview = Boolean(selectedFile || fileLoading || fileError);
              const previewNode = (
                <div
                  onClick={() => {
                    if (isCompactViewer) closePreview();
                  }}
                  className={
                    !hasActivePreview
                      ? 'hidden lg:flex lg:col-span-5 xl:col-span-6 flex-col overflow-hidden lg:h-[calc(100dvh-235px)] lg:min-h-[480px]'
                      : isCompactViewer
                        ? 'fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-sm p-0 sm:p-6'
                        : 'lg:col-span-5 xl:col-span-6 flex flex-col overflow-hidden lg:h-[calc(100dvh-235px)] lg:min-h-[480px]'
                  }
                >
                  <div
                    ref={previewSheetRef}
                    onClick={(e) => e.stopPropagation()}
                    className={
                      !hasActivePreview
                        ? 'flex flex-1 min-h-0 flex-col overflow-hidden'
                        : isCompactViewer
                          ? 'flex w-full max-w-2xl flex-col h-[86dvh] sm:h-[78dvh]'
                          : 'flex flex-1 min-h-0 flex-col overflow-hidden'
                    }
                  >
                    <div
                      className={
                        !hasActivePreview
                          ? 'flex flex-1 min-h-0 flex-col overflow-hidden'
                          : isCompactViewer
                            ? 'liquid-glass animate-sheet-in flex w-full flex-1 min-h-0 flex-col overflow-hidden rounded-t-3xl sm:rounded-3xl pb-[env(safe-area-inset-bottom,0px)] shadow-2xl border-t sm:border border-[var(--surface-border-strong)]'
                            : 'flex flex-1 min-h-0 flex-col overflow-hidden'
                      }
                    >
                {/* Mobile swipe-down grab handle when sheet open */}
                {(selectedFile || fileLoading || fileError) && (
                  <div
                    onPointerDown={handlePreviewDragStart}
                    onPointerMove={handlePreviewDragMove}
                    onPointerUp={handlePreviewDragEnd}
                    onPointerCancel={handlePreviewDragEnd}
                    style={{ touchAction: 'none' }}
                    className="lg:hidden touch-none flex justify-center pt-2.5 pb-1 shrink-0 bg-[var(--surface-terminal-chrome)]"
                  >
                    <div className="h-1 w-9 rounded-full bg-[var(--surface-border-strong)]" />
                  </div>
                )}

                {!selectedFile && !fileLoading && !fileError ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-8 text-center">
                    <div className="surface-chip flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--surface-border)] bg-[radial-gradient(circle_at_30%_20%,rgba(107,155,210,0.20),transparent_70%)]">
                      <FileCode2 className="h-6 w-6 text-[#8db4e8]" aria-hidden="true" />
                    </div>
                    <div className="space-y-1 max-w-sm">
                      <p className="text-sm font-semibold ink-1">Quick Look Inspector</p>
                      <p className="text-xs ink-3 leading-relaxed">
                        Select a file on {privacy.redactHostName(activeServer.id, activeServer.name)} to preview it here.
                      </p>
                    </div>
                  </div>
                ) : fileLoading ? (
                  <div className="flex flex-1 flex-col overflow-hidden">
                    <div className="flex items-center justify-between border-b border-[var(--surface-border)] bg-[var(--surface-terminal-chrome)] px-4 py-2.5 lg:hidden">
                      <span className="text-xs font-medium ink-2">Loading file...</span>
                      <button
                        type="button"
                        onClick={closePreview}
                        className="rounded-lg p-1.5 ink-2 hover:ink-1 cursor-pointer"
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
                        onClick={closePreview}
                        className="rounded-lg p-1.5 ink-2 hover:ink-1 cursor-pointer"
                        aria-label="Close preview"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="pill-err rounded-xl border px-3.5 py-2.5 text-xs">{privacy.redactText(fileError)}</div>
                  </div>
                ) : selectedFile ? (
                  <>
                    <div
                      onPointerDown={handlePreviewDragStart}
                      onPointerMove={handlePreviewDragMove}
                      onPointerUp={handlePreviewDragEnd}
                      onPointerCancel={handlePreviewDragEnd}
                      style={isCompactViewer ? { touchAction: 'none' } : undefined}
                      className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] px-3.5 py-2.5 bg-[var(--surface-terminal-chrome)] shrink-0 touch-none lg:touch-auto"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="truncate font-mono text-xs font-semibold ink-1">
                            {selectedFile.name}
                          </span>
                          {selectedFileExt && (
                            <span className="badge-sky rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold">
                              {selectedFileExt}
                            </span>
                          )}
                          <span className="surface-chip rounded-md px-1.5 py-0.5 font-mono text-[10px] ink-3">
                            {formatBytes(selectedFile.size)}
                          </span>
                          {selectedFile.truncated && (
                            <span className="pill-warn rounded-md border px-1.5 py-0.5 text-[10px]">
                              Capped 256 KB
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[10px] ink-3">
                          {privacy.redactPath(normalizeDisplayMountPath(selectedFile.path, hostFsPrefix))}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void copyText('path', selectedFile.path)}
                          className="surface-chip inline-flex min-h-[30px] items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] ink-2 hover:ink-1 cursor-pointer"
                          title="Copy full path"
                        >
                          {copiedKey === 'path' ? (
                            <Check className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span className="hidden sm:inline">Path</span>
                        </button>

                        {!selectedFile.isBinary && selectedFile.content !== undefined && (
                          <>
                            <button
                              type="button"
                              onClick={() => setWordWrap((w) => !w)}
                              className={`inline-flex min-h-[30px] items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] border cursor-pointer ${
                                wordWrap ? 'liquid-pill ink-1' : 'surface-chip ink-2 hover:ink-1'
                              }`}
                              title="Toggle word wrap"
                            >
                              <WrapText className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void copyText('content', selectedFile.content!)}
                              className="surface-chip inline-flex min-h-[30px] items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] ink-2 hover:ink-1 cursor-pointer"
                              title="Copy file contents"
                            >
                              {copiedKey === 'content' ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>Copy</span>
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          disabled={downloading}
                          onClick={() => void handleDownload()}
                          className="liquid-pill inline-flex min-h-[30px] items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span className="hidden sm:inline">{downloading ? 'Saving...' : 'Save'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={closePreview}
                          className="lg:hidden inline-flex h-8 w-8 items-center justify-center rounded-xl surface-chip ink-2 hover:ink-1 cursor-pointer"
                          aria-label="Close file preview"
                          title="Close preview"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="scroll-pane flex-1 min-h-0 overflow-auto bg-[var(--surface-canvas)]">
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
                              className="max-h-full max-w-full rounded-xl border border-[var(--surface-border)] object-contain shadow-lg"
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
                      ) : showLineNumbers ? (
                        <div className="p-2 sm:p-3 font-mono text-[11.5px] leading-relaxed ink-1">
                          {previewLines.map((line, idx) => (
                            <div key={idx} className="flex items-start gap-3 px-1 rounded hover:bg-[var(--surface-chip)]">
                              <span className="w-8 shrink-0 select-none text-right font-mono text-[10.5px] ink-3 tabular-nums pt-[1px]">
                                {idx + 1}
                              </span>
                              <span
                                className={`min-w-0 flex-1 ${
                                  wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                                }`}
                              >
                                {line || ' '}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <pre
                          className={`p-3.5 font-mono text-[11.5px] leading-relaxed ink-1 ${
                            wordWrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
                          }`}
                        >
                          {selectedContentText}
                        </pre>
                      )}
                    </div>
                  </>
                ) : null}
                    </div>
                  </div>
                </div>
              );

              if (hasActivePreview && isCompactViewer && typeof document !== 'undefined') {
                return createPortal(previewNode, document.body);
              }
              return previewNode;
            })()}
          </div>
        </>
      )}
    </section>
  );
};
