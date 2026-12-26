#!/usr/bin/env python3
"""
Weekly Docker auto-updater for homelab nodes (compose stacks + standalone containers).

- Updates floating-tag images (:latest, :2, :2-alpine, :stable, etc.) and git-backed
  local-build services while keeping pinned semver/digest images untouched.
- Writes an atomic JSON status report readable by The House Tour dashboard.
- Sends a concise summary notification to ntfy when configured.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any


PINNED_TAG_RE = re.compile(
    r"^(?:v?\d+\.\d+(?:\.\d+)?(?:[-._+][A-Za-z0-9.-]+)?|\d{4}\.\d{2}\.\d{2}(?:[-._][A-Za-z0-9.-]+)?)$"
)
FLOATING_KEYWORDS = {
    "latest",
    "release",
    "stable",
    "edge",
    "main",
    "master",
    "nightly",
    "lts",
    "alpine",
    "slim",
    "bookworm",
    "bullseye",
}
FLOATING_MAJOR_RE = re.compile(r"^v?\d+(?:-(?:alpine|slim|fpm|apache|bookworm|bullseye|lts))?$")
TRANSIENT_PULL_ERROR_RE = re.compile(
    r"(?:retry-after|toomanyrequests|too many requests|\b429\b|\b502\b|\b503\b|\b504\b|"
    r"timeout|timed out|temporary failure|temporarily unavailable|connection reset|\beof\b)",
    re.IGNORECASE,
)


def is_container_running(container: dict[str, Any]) -> bool:
    state = container.get("State") or {}
    return bool(state.get("Running")) and not bool(state.get("Paused"))


def is_container_running_live(name: str) -> bool:
    res = run_cmd(
        ["docker", "inspect", name, "--format", "{{.State.Running}}|{{.State.Paused}}"],
        timeout=15,
    )
    if res.returncode != 0:
        return False
    parts = res.stdout.strip().lower().split("|")
    return len(parts) == 2 and parts[0] == "true" and parts[1] != "true"


def is_compose_service_running(
    proj_name: str,
    svc_name: str,
    container_name: str,
    running_by_name: dict[str, bool],
    running_by_compose: dict[tuple[str, str], bool],
) -> bool:
    key = (proj_name, svc_name)
    if key in running_by_compose:
        return running_by_compose[key]
    return running_by_name.get(container_name, False)


def pull_with_retry(
    cmd: list[str],
    *,
    timeout: int = 600,
    max_attempts: int = 3,
    backoff_secs: tuple[float, ...] = (2.0, 5.0),
) -> subprocess.CompletedProcess[str]:
    res = run_cmd(cmd, timeout=timeout)
    attempt = 1
    while res.returncode != 0 and attempt < max_attempts:
        err_text = f"{res.stderr or ''}\n{res.stdout or ''}"
        if not TRANSIENT_PULL_ERROR_RE.search(err_text):
            break
        delay = backoff_secs[min(attempt - 1, len(backoff_secs) - 1)]
        time.sleep(delay)
        res = run_cmd(cmd, timeout=timeout)
        attempt += 1
    return res


def run_cmd(
    args: list[str],
    *,
    cwd: str | None = None,
    timeout: int = 300,
    check: bool = False,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        args,
        cwd=cwd,
        text=True,
        capture_output=True,
        timeout=timeout,
        check=check,
    )


def parse_image_ref(image: str) -> tuple[str, str]:
    """Return (image_without_digest, tag_or_digest_kind)."""
    raw = image.strip()
    if "@sha256:" in raw:
        return raw, "@sha256"
    last_colon = raw.rfind(":")
    last_slash = raw.rfind("/")
    tag = raw[last_colon + 1 :] if last_colon > last_slash else "latest"
    return raw, tag


def is_floating_tag(image: str) -> bool:
    _, tag = parse_image_ref(image)
    if not tag or tag == "@sha256":
        return False
    lower = tag.lower()
    if lower in FLOATING_KEYWORDS or FLOATING_MAJOR_RE.match(lower):
        return True
    if PINNED_TAG_RE.match(tag):
        return False
    return False


def get_image_id(image: str) -> str | None:
    res = run_cmd(["docker", "image", "inspect", image, "--format", "{{.Id}}"], timeout=20)
    if res.returncode != 0:
        return None
    val = res.stdout.strip()
    return val or None


def short_id(digest: str | None) -> str:
    if not digest:
        return "none"
    return digest.replace("sha256:", "")[:12]


WEEKDAY_INDEX = {
    "mon": 0,
    "tue": 1,
    "wed": 2,
    "thu": 3,
    "fri": 4,
    "sat": 5,
    "sun": 6,
}


def compute_next_weekly_utc(spec: str, now_utc: datetime | None = None) -> str | None:
    """Compute next ISO UTC timestamp for '<weekday>@HH:MM' (e.g. 'sun@03:30')."""
    if not spec:
        return None
    m = re.fullmatch(r"\s*([a-z]{3})@(\d{1,2}):(\d{2})\s*", spec.lower())
    if not m or m.group(1) not in WEEKDAY_INDEX:
        return None
    target_wd = WEEKDAY_INDEX[m.group(1)]
    hour, minute = int(m.group(2)), int(m.group(3))
    if hour > 23 or minute > 59:
        return None
    now = now_utc or datetime.now(timezone.utc)
    days_ahead = (target_wd - now.weekday()) % 7
    candidate = now.replace(hour=hour, minute=minute, second=0, microsecond=0) + timedelta(days=days_ahead)
    if candidate <= now:
        candidate += timedelta(days=7)
    return candidate.isoformat()


def docker_compose_cmd(config_files: list[str], project_dir: str | None = None) -> list[str]:
    cmd = ["docker", "compose"]
    if project_dir:
        cmd.extend(["--project-directory", project_dir])
        env_file = Path(project_dir) / ".env"
        if env_file.is_file():
            cmd.extend(["--env-file", str(env_file)])
    for cf in config_files:
        cmd.extend(["-f", cf])
    return cmd


def list_compose_projects() -> list[dict[str, Any]]:
    res = run_cmd(["docker", "compose", "ls", "-a", "--format", "json"], timeout=30)
    if res.returncode != 0 or not res.stdout.strip():
        return []
    try:
        data = json.loads(res.stdout)
        return data if isinstance(data, list) else []
    except json.JSONDecodeError:
        return []


def inspect_running_and_stopped_containers() -> list[dict[str, Any]]:
    res = run_cmd(["docker", "ps", "-a", "-q"], timeout=20)
    if res.returncode != 0:
        return []
    ids = [line.strip() for line in res.stdout.splitlines() if line.strip()]
    if not ids:
        return []
    insp = run_cmd(["docker", "inspect", *ids], timeout=30)
    if insp.returncode != 0:
        return []
    try:
        data = json.loads(insp.stdout)
        return data if isinstance(data, list) else []
    except json.JSONDecodeError:
        return []


def find_unsupported_standalone_features(
    container: dict[str, Any],
    old_image: dict[str, Any] | None,
) -> list[str]:
    """Identify container settings that cannot be faithfully replayed via docker run/create."""
    reasons: list[str] = []
    cfg = container.get("Config") or {}
    host_cfg = container.get("HostConfig") or {}
    old_cfg = (old_image or {}).get("Config") or {}

    if host_cfg.get("DeviceRequests"):
        reasons.append("GPU/device requests")
    entrypoint = cfg.get("Entrypoint")
    if entrypoint != old_cfg.get("Entrypoint") and isinstance(entrypoint, list) and len(entrypoint) > 1:
        reasons.append("multi-arg entrypoint")
    for m in container.get("Mounts") or []:
        if m.get("Type") == "volume" and not m.get("Name"):
            reasons.append("anonymous volume")
            break
    return reasons


def build_standalone_run_args(
    container: dict[str, Any],
    old_image: dict[str, Any] | None,
    target_image: str,
    *,
    start: bool = True,
) -> tuple[list[str], list[str]]:
    name = container.get("Name", "").lstrip("/")
    cfg = container.get("Config") or {}
    host_cfg = container.get("HostConfig") or {}
    net_settings = container.get("NetworkSettings") or {}

    old_cfg = (old_image or {}).get("Config") or {}
    old_env_set = set(old_cfg.get("Env") or [])
    old_env_keys = {e.split("=", 1)[0]: e for e in old_env_set if "=" in e}
    old_labels = old_cfg.get("Labels") or {}

    args: list[str] = (
        ["docker", "run", "-d", "--name", name] if start else ["docker", "create", "--name", name]
    )

    restart = host_cfg.get("RestartPolicy") or {}
    r_name = restart.get("Name")
    if r_name and r_name != "no":
        if r_name == "on-failure" and restart.get("MaximumRetryCount"):
            args.extend(["--restart", f"on-failure:{restart['MaximumRetryCount']}"])
        else:
            args.extend(["--restart", r_name])

    net_mode = host_cfg.get("NetworkMode") or "default"
    if net_mode and net_mode != "default":
        args.extend(["--network", net_mode])

    if cfg.get("Hostname") and len(cfg.get("Hostname", "")) != 12:
        args.extend(["--hostname", cfg["Hostname"]])
    if cfg.get("Domainname"):
        args.extend(["--domainname", cfg["Domainname"]])
    if cfg.get("StopSignal") and cfg.get("StopSignal") != old_cfg.get("StopSignal"):
        args.extend(["--stop-signal", str(cfg["StopSignal"])])
    if cfg.get("StopTimeout") is not None and cfg.get("StopTimeout") != old_cfg.get("StopTimeout"):
        args.extend(["--stop-timeout", str(cfg["StopTimeout"])])

    if host_cfg.get("Privileged"):
        args.append("--privileged")
    if host_cfg.get("ReadonlyRootfs"):
        args.append("--read-only")
    if host_cfg.get("Runtime"):
        args.extend(["--runtime", str(host_cfg["Runtime"])])
    if host_cfg.get("IpcMode") and host_cfg.get("IpcMode") != "private":
        args.extend(["--ipc", str(host_cfg["IpcMode"])])
    if host_cfg.get("PidMode"):
        args.extend(["--pid", str(host_cfg["PidMode"])])
    if host_cfg.get("UTSMode"):
        args.extend(["--uts", str(host_cfg["UTSMode"])])
    if host_cfg.get("ShmSize") and int(host_cfg["ShmSize"]) != 67108864:
        args.extend(["--shm-size", str(host_cfg["ShmSize"])])
    if host_cfg.get("Memory"):
        args.extend(["--memory", str(host_cfg["Memory"])])
    if host_cfg.get("NanoCpus"):
        cpus = float(host_cfg["NanoCpus"]) / 1_000_000_000.0
        args.extend(["--cpus", f"{cpus:g}"])
    if host_cfg.get("CpusetCpus"):
        args.extend(["--cpuset-cpus", str(host_cfg["CpusetCpus"])])
    if host_cfg.get("PidsLimit") and int(host_cfg["PidsLimit"]) > 0:
        args.extend(["--pids-limit", str(host_cfg["PidsLimit"])])

    for grp in host_cfg.get("GroupAdd") or []:
        args.extend(["--group-add", str(grp)])
    for ulim in host_cfg.get("Ulimits") or []:
        u_name = ulim.get("Name")
        u_soft = ulim.get("Soft")
        u_hard = ulim.get("Hard")
        if u_name and u_soft is not None and u_hard is not None:
            args.extend(["--ulimit", f"{u_name}={u_soft}:{u_hard}"])

    log_cfg = host_cfg.get("LogConfig") or {}
    if log_cfg.get("Type"):
        args.extend(["--log-driver", str(log_cfg["Type"])])
        for lk, lv in (log_cfg.get("Config") or {}).items():
            args.extend(["--log-opt", f"{lk}={lv}"])

    for k, v in (cfg.get("Labels") or {}).items():
        if old_labels.get(k) == v:
            continue
        args.extend(["--label", f"{k}={v}"])

    hc = cfg.get("Healthcheck") or {}
    if hc and hc != (old_cfg.get("Healthcheck") or {}):
        test = hc.get("Test") or []
        if test == ["NONE"]:
            args.append("--no-healthcheck")
        elif len(test) >= 2 and test[0] in ("CMD-SHELL", "CMD"):
            cmd_str = test[1] if test[0] == "CMD-SHELL" else " ".join(test[1:])
            args.extend(["--health-cmd", cmd_str])
            if hc.get("Interval"):
                args.extend(["--health-interval", f"{int(hc['Interval']) // 1_000_000_000}s"])
            if hc.get("Timeout"):
                args.extend(["--health-timeout", f"{int(hc['Timeout']) // 1_000_000_000}s"])
            if hc.get("StartPeriod"):
                args.extend(["--health-start-period", f"{int(hc['StartPeriod']) // 1_000_000_000}s"])
            if hc.get("Retries"):
                args.extend(["--health-retries", str(hc["Retries"])])

    for cap in host_cfg.get("CapAdd") or []:
        args.extend(["--cap-add", cap])
    for cap in host_cfg.get("CapDrop") or []:
        args.extend(["--cap-drop", cap])
    for opt in host_cfg.get("SecurityOpt") or []:
        args.extend(["--security-opt", opt])
    for dns in host_cfg.get("Dns") or []:
        args.extend(["--dns", dns])
    for host_entry in host_cfg.get("ExtraHosts") or []:
        args.extend(["--add-host", host_entry])
    for dev in host_cfg.get("Devices") or []:
        src = dev.get("PathOnHost")
        dst = dev.get("PathInContainer") or src
        perm = dev.get("CgroupPermissions") or "rwm"
        if src:
            args.extend(["--device", f"{src}:{dst}:{perm}"])
    for dst, opts in (host_cfg.get("Tmpfs") or {}).items():
        spec = f"{dst}:{opts}" if opts else dst
        args.extend(["--tmpfs", spec])

    seen_ports: set[tuple[str, str, str]] = set()
    for container_port, bindings in (host_cfg.get("PortBindings") or {}).items():
        if not bindings:
            continue
        for b in bindings:
            hip = (b.get("HostIp") or "").strip()
            hport = (b.get("HostPort") or "").strip()
            if not hport:
                continue
            key = (hip, hport, container_port)
            if key in seen_ports:
                continue
            seen_ports.add(key)
            if hip and hip not in ("0.0.0.0", "::"):
                args.extend(["-p", f"{hip}:{hport}:{container_port}"])
            else:
                args.extend(["-p", f"{hport}:{container_port}"])

    seen_mounts: set[str] = set()
    for m in container.get("Mounts") or []:
        mtype = m.get("Type")
        dst = m.get("Destination")
        rw = m.get("RW", True)
        ro_suffix = "" if rw else ":ro"
        if mtype == "bind":
            src = m.get("Source")
            if src and dst and dst not in seen_mounts:
                seen_mounts.add(dst)
                args.extend(["-v", f"{src}:{dst}{ro_suffix}"])
        elif mtype == "volume":
            vol_name = m.get("Name")
            if vol_name and dst and dst not in seen_mounts:
                seen_mounts.add(dst)
                args.extend(["-v", f"{vol_name}:{dst}{ro_suffix}"])

    for env_entry in cfg.get("Env") or []:
        if "=" not in env_entry:
            continue
        k = env_entry.split("=", 1)[0]
        if env_entry in old_env_set and old_env_keys.get(k) == env_entry:
            continue
        args.extend(["-e", env_entry])

    user = cfg.get("User")
    if user and user != old_cfg.get("User"):
        args.extend(["--user", user])

    workdir = cfg.get("WorkingDir")
    if workdir and workdir != old_cfg.get("WorkingDir"):
        args.extend(["--workdir", workdir])

    entrypoint = cfg.get("Entrypoint")
    if entrypoint != old_cfg.get("Entrypoint") and entrypoint:
        if len(entrypoint) == 1:
            args.extend(["--entrypoint", entrypoint[0]])

    args.append(target_image)

    cmd = cfg.get("Cmd")
    if cmd and cmd != old_cfg.get("Cmd"):
        args.extend(cmd)

    extra_nets = [
        n for n in (net_settings.get("Networks") or {}).keys() if n != net_mode and n != "bridge"
    ]
    return args, extra_nets


def update_git_build_service(
    project_name: str,
    svc_name: str,
    project_dir: str,
    base_cmd: list[str],
    dry_run: bool,
    *,
    start: bool = True,
) -> tuple[str, str | None]:
    """Handle local git-backed Docker build services (e.g. cctvql)."""
    src_git = Path(project_dir) / "src" / ".git"
    repo_dir = Path(project_dir) / "src" if src_git.is_dir() else Path(project_dir)
    if not (repo_dir / ".git").is_dir():
        return "up-to-date", None

    fetch = run_cmd(["git", "-C", str(repo_dir), "fetch", "--quiet"], timeout=60)
    if fetch.returncode != 0:
        return "error", f"git fetch failed: {fetch.stderr.strip() or fetch.stdout.strip()}"

    local_sha = run_cmd(["git", "-C", str(repo_dir), "rev-parse", "HEAD"], timeout=15).stdout.strip()
    upstream_res = run_cmd(["git", "-C", str(repo_dir), "rev-parse", "@{u}"], timeout=15)
    if upstream_res.returncode != 0:
        return "up-to-date", None
    remote_sha = upstream_res.stdout.strip()

    if local_sha == remote_sha:
        return "up-to-date", None

    if dry_run:
        return "would-update", f"{local_sha[:8]} -> {remote_sha[:8]}"

    pull_res = run_cmd(["git", "-C", str(repo_dir), "pull", "--ff-only"], timeout=120)
    if pull_res.returncode != 0:
        return "error", f"git pull failed: {pull_res.stderr.strip()}"

    mode_flags = ["-d"] if start else ["--no-start"]
    up_cmd = [*base_cmd, "up", *mode_flags, "--build", "--no-deps", svc_name]
    res = run_cmd(up_cmd, timeout=600)
    if res.returncode != 0:
        return "error", f"compose build failed: {res.stderr.strip()}"

    return "updated", f"{local_sha[:8]} -> {remote_sha[:8]}"


def send_ntfy(url: str, topic: str, title: str, message: str, priority: str = "default") -> None:
    if not url or not topic:
        return
    endpoint = f"{url.rstrip('/')}/{topic.lstrip('/')}"
    req = urllib.request.Request(
        endpoint,
        data=message.encode("utf-8"),
        method="POST",
        headers={
            "Title": title,
            "Priority": priority,
            "Tags": "whale,arrows_clockwise" if priority == "default" else "warning,whale",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=8):
            pass
    except Exception as exc:
        print(f"[warn] failed to notify ntfy ({endpoint}): {exc}", file=sys.stderr)


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".autoupdate-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
            f.write("\n")
        os.chmod(tmp_name, 0o644)
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def run_autoupdate(args: argparse.Namespace) -> int:
    started = time.time()
    host = socket.gethostname()
    now_iso = datetime.now(timezone.utc).isoformat()

    updated: list[dict[str, Any]] = []
    up_to_date: list[str] = []
    pinned: list[dict[str, str]] = []
    skipped_stopped: list[str] = []
    errors: list[dict[str, str]] = []
    checked_count = 0

    all_containers = inspect_running_and_stopped_containers()
    running_by_name: dict[str, bool] = {}
    running_by_compose: dict[tuple[str, str], bool] = {}
    image_id_by_name: dict[str, str] = {}
    image_id_by_compose: dict[tuple[str, str], str] = {}
    for c in all_containers:
        cname = (c.get("Name") or "").lstrip("/")
        is_running = is_container_running(c)
        c_image_id = c.get("Image") or ""
        if cname:
            running_by_name[cname] = is_running
            if c_image_id:
                image_id_by_name[cname] = c_image_id
        labels = (c.get("Config") or {}).get("Labels") or {}
        comp_proj = labels.get("com.docker.compose.project")
        comp_svc = labels.get("com.docker.compose.service")
        if comp_proj and comp_svc:
            key = (comp_proj, comp_svc)
            running_by_compose[key] = running_by_compose.get(key, False) or is_running
            if c_image_id and key not in image_id_by_compose:
                image_id_by_compose[key] = c_image_id
    handled_container_names: set[str] = set()
    handled_compose_services: set[tuple[str, str]] = set()

    # 1. Compose stacks
    for proj in list_compose_projects():
        proj_name = proj.get("Name") or "compose"
        raw_files = proj.get("ConfigFiles") or ""
        config_files = [f.strip() for f in raw_files.split(",") if f.strip()]
        if not config_files:
            continue

        unreadable = [cf for cf in config_files if not os.access(cf, os.R_OK)]
        if unreadable:
            # Skip unreadable root-owned compose stacks gracefully and inspect their containers below
            continue

        project_dir = str(Path(config_files[0]).parent)
        base_cmd = docker_compose_cmd(config_files, project_dir)
        cfg_res = run_cmd([*base_cmd, "config", "--format", "json"], timeout=30)
        if cfg_res.returncode != 0:
            errors.append(
                {"name": proj_name, "error": cfg_res.stderr.strip() or "docker compose config failed"}
            )
            continue

        try:
            cfg = json.loads(cfg_res.stdout)
        except json.JSONDecodeError as exc:
            errors.append({"name": proj_name, "error": f"invalid compose json: {exc}"})
            continue

        services: dict[str, Any] = cfg.get("services") or {}
        for svc_name, svc in services.items():
            container_name = svc.get("container_name") or f"{proj_name}-{svc_name}-1"
            handled_container_names.add(container_name)
            handled_compose_services.add((proj_name, svc_name))
            image = svc.get("image") or ""
            checked_count += 1

            # Skip services whose container does not exist (e.g. removed or unstarted profile),
            # while still pulling/recreating stopped containers with --no-start so they stay down.
            exists = (
                container_name in running_by_name
                or (proj_name, svc_name) in running_by_compose
            )
            if not exists:
                skipped_stopped.append(container_name)
                continue

            was_running = is_compose_service_running(
                proj_name, svc_name, container_name, running_by_name, running_by_compose
            )

            if svc.get("build") and (not image or image.startswith("sethihomelab/")):
                status, detail = update_git_build_service(
                    proj_name,
                    svc_name,
                    project_dir,
                    base_cmd,
                    args.dry_run,
                    start=was_running,
                )
                if status in ("updated", "would-update"):
                    entry: dict[str, Any] = {
                        "name": container_name,
                        "image": image or svc_name,
                        "kind": "compose-build",
                        "fromDigest": (detail or "").split(" -> ")[0],
                        "toDigest": (detail or "").split(" -> ")[-1],
                    }
                    if not was_running:
                        entry["wasStopped"] = True
                    updated.append(entry)
                elif status == "error":
                    errors.append({"name": container_name, "error": detail or "build error"})
                else:
                    up_to_date.append(container_name)
                continue

            if not image:
                continue

            if not args.include_pinned and not is_floating_tag(image):
                pinned.append({"name": container_name, "image": image})
                continue

            old_id = (
                image_id_by_compose.get((proj_name, svc_name))
                or image_id_by_name.get(container_name)
                or get_image_id(image)
            )
            if args.dry_run:
                up_to_date.append(container_name)
                continue

            pull_res = pull_with_retry([*base_cmd, "pull", svc_name], timeout=600)
            if pull_res.returncode != 0:
                errors.append(
                    {
                        "name": container_name,
                        "error": pull_res.stderr.strip() or f"pull failed for {image}",
                    }
                )
                continue

            new_id = get_image_id(image)
            if new_id and old_id != new_id:
                # Re-check live state so stopped containers stay stopped (--no-start) and
                # containers started/stopped during the pull match their current state.
                is_running_now = is_container_running_live(container_name)
                mode_flags = ["-d"] if is_running_now else ["--no-start"]
                up_res = run_cmd([*base_cmd, "up", *mode_flags, "--no-deps", svc_name], timeout=300)
                if up_res.returncode != 0:
                    errors.append(
                        {
                            "name": container_name,
                            "error": up_res.stderr.strip() or f"compose up failed for {svc_name}",
                        }
                    )
                    continue
                entry = {
                    "name": container_name,
                    "image": image,
                    "kind": "compose",
                    "fromDigest": short_id(old_id),
                    "toDigest": short_id(new_id),
                }
                if not is_running_now:
                    entry["wasStopped"] = True
                updated.append(entry)
            else:
                up_to_date.append(container_name)

    # 2. Standalone containers (and any containers from unreadable compose paths)
    for c in all_containers:
        cname = (c.get("Name") or "").lstrip("/")
        if not cname or cname in handled_container_names:
            continue
        labels = (c.get("Config") or {}).get("Labels") or {}
        comp_proj = labels.get("com.docker.compose.project")
        comp_svc = labels.get("com.docker.compose.service")
        if comp_proj:
            if comp_svc and (comp_proj, comp_svc) in handled_compose_services:
                continue
            # Unreadable compose file (e.g. root-owned CasaOS app) — record status without double counting
            image = (c.get("Config") or {}).get("Image") or ""
            checked_count += 1
            if not is_container_running(c):
                skipped_stopped.append(cname)
            elif image and not is_floating_tag(image):
                pinned.append({"name": cname, "image": image})
            else:
                up_to_date.append(cname)
            continue

        image = (c.get("Config") or {}).get("Image") or ""
        if not image:
            continue
        checked_count += 1

        if not args.include_pinned and not is_floating_tag(image):
            pinned.append({"name": cname, "image": image})
            continue

        old_id = c.get("Image") or get_image_id(image)
        if args.dry_run:
            up_to_date.append(cname)
            continue

        pull_res = pull_with_retry(["docker", "pull", image], timeout=600)
        if pull_res.returncode != 0:
            errors.append(
                {"name": cname, "error": pull_res.stderr.strip() or f"pull failed for {image}"}
            )
            continue

        new_id = get_image_id(image)
        if new_id and old_id and new_id != old_id:
            # Re-check live state: stopped standalone containers are recreated via `docker create`
            # so they get the new image while staying stopped.
            is_running_now = is_container_running_live(cname)
            old_img_insp = run_cmd(["docker", "image", "inspect", old_id], timeout=20)
            old_img_obj = None
            if old_img_insp.returncode == 0:
                try:
                    parsed_img = json.loads(old_img_insp.stdout)
                    old_img_obj = parsed_img[0] if isinstance(parsed_img, list) and parsed_img else None
                except json.JSONDecodeError:
                    old_img_obj = None

            unsupported = find_unsupported_standalone_features(c, old_img_obj)
            if unsupported:
                pinned.append({
                    "name": cname,
                    "image": f"{image} (skipped: {', '.join(unsupported)})",
                })
                continue

            run_args, extra_nets = build_standalone_run_args(c, old_img_obj, image, start=is_running_now)
            rm_res = run_cmd(["docker", "rm", "-f", cname], timeout=30)
            if rm_res.returncode != 0:
                errors.append({"name": cname, "error": rm_res.stderr.strip() or "docker rm failed"})
                continue

            recreate_res = run_cmd(run_args, timeout=120)
            if recreate_res.returncode != 0:
                # Roll back to old image ID if recreate fails
                rollback_args, rollback_nets = build_standalone_run_args(
                    c, old_img_obj, old_id, start=is_running_now
                )
                run_cmd(rollback_args, timeout=120)
                for enet in rollback_nets:
                    run_cmd(["docker", "network", "connect", enet, cname], timeout=20)
                errors.append(
                    {
                        "name": cname,
                        "error": recreate_res.stderr.strip() or (
                            "docker run failed (rolled back)"
                            if is_running_now
                            else "docker create failed (rolled back)"
                        ),
                    }
                )
                continue

            for enet in extra_nets:
                run_cmd(["docker", "network", "connect", enet, cname], timeout=20)

            entry = {
                "name": cname,
                "image": image,
                "kind": "standalone",
                "fromDigest": short_id(old_id),
                "toDigest": short_id(new_id),
            }
            if not is_running_now:
                entry["wasStopped"] = True
            updated.append(entry)
        else:
            up_to_date.append(cname)

    pruned_space = None
    if not args.dry_run and not args.no_prune:
        prune_res = run_cmd(["docker", "image", "prune", "-f"], timeout=120)
        if prune_res.returncode == 0:
            for line in prune_res.stdout.splitlines():
                if "reclaimed space:" in line.lower():
                    pruned_space = line.split(":", 1)[1].strip()

    duration_sec = round(time.time() - started, 2)
    overall_status = "error" if (errors and not updated and not up_to_date) else "partial" if errors else "ok"
    next_run_at = compute_next_weekly_utc(args.schedule_utc)

    report: dict[str, Any] = {
        "host": host,
        "schedule": args.schedule_label,
        **({"nextRunAt": next_run_at} if next_run_at else {}),
        "lastRunAt": now_iso,
        "durationSec": duration_sec,
        "dryRun": bool(args.dry_run),
        "status": overall_status,
        "checkedCount": checked_count,
        "updatedCount": len(updated),
        "upToDateCount": len(up_to_date),
        "skippedPinnedCount": len(pinned),
        "skippedStoppedCount": len(skipped_stopped),
        "errorCount": len(errors),
        "updated": updated,
        "upToDate": sorted(up_to_date),
        "pinned": pinned,
        "skippedStopped": sorted(skipped_stopped),
        "errors": errors,
        **({"prunedSpace": pruned_space} if pruned_space else {}),
    }

    # Preserve recent run history (last 8 runs)
    status_path = Path(args.status_file)
    recent_runs: list[dict[str, Any]] = []
    if status_path.is_file():
        try:
            prev = json.loads(status_path.read_text(encoding="utf-8"))
            if isinstance(prev.get("recentRuns"), list):
                recent_runs = prev["recentRuns"]
        except Exception:
            pass

    if not args.dry_run:
        run_summary = {
            "runAt": now_iso,
            "status": overall_status,
            "updatedCount": len(updated),
            "errorCount": len(errors),
            "durationSec": duration_sec,
            "updatedNames": [u["name"] for u in updated],
        }
        report["recentRuns"] = ([run_summary] + recent_runs)[:8]
        atomic_write_json(status_path, report)

    if args.log_file and not args.dry_run:
        log_path = Path(args.log_file)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as lf:
            lf.write(
                f"[{now_iso}] host={host} status={overall_status} checked={checked_count} "
                f"updated={len(updated)} pinned={len(pinned)} stopped={len(skipped_stopped)} errors={len(errors)} "
                f"duration={duration_sec}s updated_list={[u['name'] for u in updated]}\n"
            )

    if args.ntfy_url and not args.dry_run and (args.notify_always or updated or errors):
        stopped_part = f" · Stopped skipped: {len(skipped_stopped)}" if skipped_stopped else ""
        lines = [
            f"Host: {host}",
            f"Checked: {checked_count} · Updated: {len(updated)} · Pinned skipped: {len(pinned)}{stopped_part} · Errors: {len(errors)}",
        ]
        if updated:
            lines.append(
                "Updated: "
                + ", ".join(
                    f"{u['name']} ({u['toDigest']}{', stayed stopped' if u.get('wasStopped') else ''})"
                    for u in updated
                )
            )
        if errors:
            lines.append("Errors: " + "; ".join(f"{e['name']}: {e['error']}" for e in errors[:4]))
        if pruned_space:
            lines.append(f"Reclaimed: {pruned_space}")
        send_ntfy(
            args.ntfy_url,
            args.ntfy_topic,
            title=f"Docker Auto-Update · {host} ({overall_status.upper()})",
            message="\n".join(lines),
            priority="high" if errors else "default",
        )

    print(json.dumps(report, indent=2))
    return 1 if errors else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Weekly Docker image auto-updater")
    parser.add_argument(
        "--status-file",
        default="/var/lib/docker-autoupdate/status.json",
        help="Path to write atomic JSON status summary",
    )
    parser.add_argument("--log-file", default="", help="Optional append log file path")
    parser.add_argument("--ntfy-url", default="", help="ntfy base URL (e.g. http://100.85.121.99:8086)")
    parser.add_argument("--ntfy-topic", default="sethihomelab-alerts", help="ntfy topic name")
    parser.add_argument("--notify-always", action="store_true", help="Send ntfy notification even when 0 updates")
    parser.add_argument("--include-pinned", action="store_true", help="Also pull pinned semver tags")
    parser.add_argument("--no-prune", action="store_true", help="Skip docker image prune -f")
    parser.add_argument("--schedule-label", default="Weekly (Sundays)", help="Human schedule label")
    parser.add_argument("--schedule-utc", default="", help="Weekly schedule spec '<day>@HH:MM' in UTC (e.g. 'sun@03:30')")
    parser.add_argument("--dry-run", action="store_true", help="Check and print plan without pulling or modifying")
    args = parser.parse_args()
    return run_autoupdate(args)


if __name__ == "__main__":
    raise SystemExit(main())
