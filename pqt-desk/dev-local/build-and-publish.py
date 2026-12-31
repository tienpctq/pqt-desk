#!/usr/bin/env python3
"""
PQT Desk Fast Local Release Builder & Publisher
Builds Windows x64 self-extracting installer locally (~1.5-2 min for Flutter UI changes),
generates SHA256SUMS.txt + update-manifest.json, uploads to GitHub Releases using the
existing Git Credential Manager token, and immediately refreshes Cloudflare cache at
https://update-remote.pctq.id.vn/refresh.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path


def log(msg: str):
    print(msg, flush=True)


def run_cmd(cmd: list[str], cwd: Path, env: dict | None = None):
    log(f"  $ {' '.join(cmd)}")
    res = subprocess.run(cmd, cwd=str(cwd), env=env)
    if res.returncode != 0:
        raise RuntimeError(f"Lenh that bai (exit {res.returncode}): {' '.join(cmd)}")


def ensure_brotli():
    try:
        import brotli  # noqa: F401
    except ImportError:
        log("==> Cai dat thu vien Python 'brotli' (chi 1 lan duy nhat)...")
        run_cmd([sys.executable, "-m", "pip", "install", "--quiet", "brotli"], Path.cwd())


def get_github_token() -> str:
    for env_key in ("GITHUB_TOKEN", "GH_TOKEN"):
        val = os.environ.get(env_key, "").strip()
        if val:
            return val

    proc = subprocess.run(
        ["git", "credential", "fill"],
        input="protocol=https\nhost=github.com\n\n",
        text=True,
        capture_output=True,
    )
    if proc.returncode == 0:
        for line in proc.stdout.splitlines():
            if line.startswith("password="):
                tok = line.split("=", 1)[1].strip()
                if tok:
                    return tok

    raise RuntimeError(
        "Khong tim thay token GitHub trong Git Credential Manager. "
        "Hay thu 'git push' 1 lan de dang nhap GitHub truoc."
    )


def update_version_files(repo: Path, version: str, github_repo: str):
    cfg_path = repo / "pqt-desk" / "pqt-config.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    cfg["appVersion"] = version
    cfg_path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Dong bo phien ban vao flutter/lib/utils/pqt_updater.dart (va patcher)
    patcher = repo / "pqt-desk" / "patches" / "apply_pqt_desk.py"
    run_cmd(
        [
            sys.executable,
            str(patcher),
            "--repo",
            str(repo),
            "--pqt-dir",
            str(repo / "pqt-desk"),
            "--version",
            version,
            "--github-repo",
            github_repo,
        ],
        cwd=repo,
    )


def seed_release_native_base(repo: Path, rebuild_rust: bool) -> Path:
    base_dir = repo / "target" / "pqt_release_base"
    base_dir.mkdir(parents=True, exist_ok=True)
    release_dll = repo / "target" / "release" / "librustdesk.dll"

    if rebuild_rust:
        log("\n==> [1/5] Bien dich lai loi Rust Release (cargo build --release)...")
        run_cmd(
            [
                "cargo",
                "build",
                "--locked",
                "--features",
                "flutter,hwcodec,vram",
                "--lib",
                "--release",
            ],
            cwd=repo,
        )
        if not release_dll.exists():
            raise RuntimeError("Build Rust Release xong nhung khong thay target/release/librustdesk.dll")
        shutil.copy2(release_dll, base_dir / "librustdesk.dll")
        vd_dll = repo / "target" / "release" / "deps" / "dylib_virtual_display.dll"
        if vd_dll.exists():
            shutil.copy2(vd_dll, base_dir / "dylib_virtual_display.dll")
        return base_dir

    # Che do Build nhanh: tim bo DLL Release co san (uu tien ban moi nhat co data/app.so)
    candidates: list[Path] = []
    if release_dll.exists():
        candidates.append(release_dll.parent)

    pf_dir = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "RustDesk"
    if (pf_dir / "data" / "app.so").exists() and (pf_dir / "librustdesk.dll").exists():
        candidates.append(pf_dir)

    local_app = Path(os.environ.get("LOCALAPPDATA", "")) / "rustdesk"
    if (local_app / "data" / "app.so").exists() and (local_app / "librustdesk.dll").exists():
        candidates.append(local_app)

    if (base_dir / "librustdesk.dll").exists():
        candidates.append(base_dir)

    # Chon nguon co librustdesk.dll moi nhat
    if candidates:
        best = max(candidates, key=lambda d: (d / "librustdesk.dll").stat().st_mtime)
        log(f"\n==> [1/5] Che do Build nhanh: su dung loi Rust Release co san tu {best}")
        if best.resolve() != base_dir.resolve():
            for fname in ("librustdesk.dll", "dylib_virtual_display.dll", "WindowInjection.dll"):
                src = best / fname
                if src.exists():
                    shutil.copy2(src, base_dir / fname)
            usb_src = best / "usbmmidd_v2"
            usb_dst = base_dir / "usbmmidd_v2"
            if usb_src.is_dir():
                if usb_dst.exists():
                    shutil.rmtree(usb_dst)
                shutil.copytree(usb_src, usb_dst)
        # CMakeLists.txt cua Flutter Windows copy ../../target/release/librustdesk.dll khi build Release
        release_dll.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(base_dir / "librustdesk.dll", release_dll)
        return base_dir

    # Neu chua co bat ky ban Release nao tren may -> tu dong build Rust Release 1 lan
    log("\n==> [1/5] Chua co ban Rust Release tren may -> Tu dong bien dich Rust Release (lan dau)...")
    return seed_release_native_base(repo, rebuild_rust=True)


def build_and_pack_windows(repo: Path, base_dir: Path, version: str) -> Path:
    flutter_dir = repo / "flutter"
    log("\n==> [2/5] Bien dich giao dien Flutter Windows Release...")
    flutter_cmd = ["flutter.bat", "build", "windows", "--release"]
    if (flutter_dir / ".dart_tool" / "package_config.json").exists():
        flutter_cmd.append("--no-pub")
    run_cmd(flutter_cmd, cwd=flutter_dir)

    release_out = flutter_dir / "build" / "windows" / "x64" / "runner" / "Release"
    if not (release_out / "rustdesk.exe").exists():
        raise RuntimeError(f"Khong tim thay {release_out / 'rustdesk.exe'}")

    stage_dir = repo / "target" / "pqt_pack_stage"
    if stage_dir.exists():
        shutil.rmtree(stage_dir)
    shutil.copytree(release_out, stage_dir)

    # Bo sung cac DLL native / driver phu tro
    for fname in ("librustdesk.dll", "dylib_virtual_display.dll", "WindowInjection.dll"):
        src = base_dir / fname
        if src.exists() and not (stage_dir / fname).exists():
            shutil.copy2(src, stage_dir / fname)
    usb_src = base_dir / "usbmmidd_v2"
    if usb_src.is_dir() and not (stage_dir / "usbmmidd_v2").exists():
        shutil.copytree(usb_src, stage_dir / "usbmmidd_v2")

    # Copy Runner.res (icon + ProductName PQT Desk) cho portable packer
    for res_candidate in (
        flutter_dir / "build" / "windows" / "x64" / "runner" / "rustdesk.dir" / "Release" / "Runner.res",
        flutter_dir / "build" / "windows" / "x64" / "runner" / "CMakeFiles",
    ):
        if res_candidate.is_file():
            shutil.copy2(res_candidate, repo / "libs" / "portable" / "Runner.res")
            break
    else:
        found = list((flutter_dir / "build" / "windows").rglob("Runner.res"))
        if found:
            shutil.copy2(found[0], repo / "libs" / "portable" / "Runner.res")

    log("\n==> [3/5] Dong goi file cai dat .exe tu giai nen (libs/portable)...")
    ensure_brotli()
    portable_dir = repo / "libs" / "portable"
    run_cmd(
        [
            sys.executable,
            "generate.py",
            "-f",
            str(stage_dir),
            "-o",
            ".",
            "-e",
            str(stage_dir / "rustdesk.exe"),
        ],
        cwd=portable_dir,
    )

    packed_exe = repo / "target" / "release" / "rustdesk-portable-packer.exe"
    if not packed_exe.exists():
        raise RuntimeError(f"Khong tim thay file dong goi {packed_exe}")

    dist_dir = repo / "target" / "pqt_dist"
    if dist_dir.exists():
        shutil.rmtree(dist_dir)
    dist_dir.mkdir(parents=True, exist_ok=True)

    tag = f"v{version.lstrip('vV')}"
    final_exe = dist_dir / f"PQT-Desk-{tag}-x86_64.exe"
    shutil.copy2(packed_exe, final_exe)
    log(f"  [OK] Da tao: {final_exe} ({final_exe.stat().st_size / (1024 * 1024):.2f} MB)")
    return dist_dir


def generate_metadata(
    dist_dir: Path,
    version: str,
    notes: str,
    mandatory: bool,
    min_version: str,
):
    sums_lines = []
    assets_manifest = {}
    for path in sorted(dist_dir.iterdir()):
        if not path.is_file():
            continue
        h = hashlib.sha256()
        with path.open("rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        digest = h.hexdigest()
        sums_lines.append(f"{digest}  {path.name}")
        lower = path.name.lower()
        entry = {"name": path.name, "sha256": digest, "size": path.stat().st_size}
        if lower.endswith(".exe") and "x86_64" in lower:
            assets_manifest["windows_x64"] = entry
        elif lower.endswith(".apk") and ("aarch64" in lower or "arm64" in lower):
            assets_manifest["android_arm64"] = entry

    (dist_dir / "SHA256SUMS.txt").write_text("\n".join(sums_lines) + "\n", encoding="utf-8")
    manifest = {
        "version": version.lstrip("vV"),
        "mandatory": mandatory,
        "min_version": min_version.strip().lstrip("vV"),
        "release_notes": notes.strip(),
        "published_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "assets": assets_manifest,
    }
    (dist_dir / "update-manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    log("  [OK] Da tao SHA256SUMS.txt & update-manifest.json")


def gh_api(token: str, method: str, url: str, data: bytes | None = None, content_type: str = "application/json"):
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "PQT-Desk-Local-Publisher/1.0",
    }
    if data is not None:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            raw = resp.read().decode("utf-8", "ignore")
            return resp.status, (json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", "ignore")
        return e.code, {"error": err_body}


def publish_github_release(
    token: str,
    github_repo: str,
    version: str,
    notes: str,
    dist_dir: Path,
):
    tag = f"v{version.lstrip('vV')}"
    api_base = f"https://api.github.com/repos/{github_repo}"
    log(f"\n==> [4/5] Phat hanh ban {tag} len {github_repo} (de Cloudflare phan phoi)...")

    # Kiem tra xem release tag da ton tai chua; neu co thi xoa release cu de dang lai sach
    st, existing = gh_api(token, "GET", f"{api_base}/releases/tags/{urllib.parse.quote(tag)}")
    if st == 200 and existing.get("id"):
        log(f"  [INFO] Release {tag} da ton tai -> Cap nhat lai release moi...")
        gh_api(token, "DELETE", f"{api_base}/releases/{existing['id']}")

    create_payload = json.dumps(
        {
            "tag_name": tag,
            "target_commitish": "master",
            "name": f"PQT Desk {tag}",
            "body": notes.strip() or f"Phát hành PQT Desk {tag}.",
            "draft": False,
            "prerelease": False,
            "make_latest": "true",
        },
        ensure_ascii=False,
    ).encode("utf-8")

    st, created = gh_api(token, "POST", f"{api_base}/releases", data=create_payload)
    if st not in (200, 201) or not created.get("upload_url"):
        raise RuntimeError(f"Khong tao duoc Release {tag} (HTTP {st}): {created}")

    upload_base = created["upload_url"].split("{", 1)[0]
    for path in sorted(dist_dir.iterdir()):
        if not path.is_file():
            continue
        size_mb = path.stat().st_size / (1024 * 1024)
        log(f"  [UPLOAD] {path.name} ({size_mb:.2f} MB)...")
        ctype = (
            "application/json"
            if path.name.endswith(".json")
            else ("text/plain" if path.name.endswith(".txt") else "application/octet-stream")
        )
        up_url = f"{upload_base}?name={urllib.parse.quote(path.name)}"
        st_up, res_up = gh_api(token, "POST", up_url, data=path.read_bytes(), content_type=ctype)
        if st_up not in (200, 201):
            raise RuntimeError(f"Upload {path.name} that bai (HTTP {st_up}): {res_up}")
        log(f"  [OK] Da tai len {path.name}")


def refresh_cloudflare_portal(cloudflare_url: str):
    base = cloudflare_url.rstrip("/")
    log(f"\n==> [5/5] Lam moi cache Cloudflare tai {base}/refresh ...")
    try:
        req = urllib.request.Request(
            f"{base}/refresh",
            headers={"User-Agent": "PQT-Desk-Local-Publisher/1.0"},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read().decode("utf-8", "ignore")
            log(f"  [OK] Cloudflare phan hoi (HTTP {resp.status}): {body.strip()}")
    except Exception as e:
        log(f"  [WARN] Khong goi duoc /refresh (cache se tu lam moi sau toi da 5 phut): {e}")


def main():
    parser = argparse.ArgumentParser(description="Build & publish PQT Desk Windows release fast from local PC")
    parser.add_argument("--repo", default=r"C:\src\pqt-desk")
    parser.add_argument("--version", required=True)
    parser.add_argument("--notes", default="")
    parser.add_argument("--mandatory", action="store_true")
    parser.add_argument("--min-version", default="")
    parser.add_argument("--rebuild-rust", action="store_true")
    parser.add_argument("--github-repo", default="tienpctq/pqt-desk")
    parser.add_argument("--cloudflare-url", default="https://update-remote.pctq.id.vn")
    args = parser.parse_args()

    repo = Path(args.repo).resolve()
    version = args.version.strip().lstrip("vV")
    if not re.match(r"^\d+\.\d+\.\d+", version):
        raise SystemExit(f"So phien ban khong hop le: '{version}' (vd: 1.0.3)")

    log("==============================================================")
    log(f"  PQT DESK — BUILD NHANH & DAY LEN CLOUDFLARE (v{version})")
    log("==============================================================")

    token = get_github_token()
    update_version_files(repo, version, args.github_repo)
    base_dir = seed_release_native_base(repo, rebuild_rust=args.rebuild_rust)
    dist_dir = build_and_pack_windows(repo, base_dir, version)
    generate_metadata(dist_dir, version, args.notes, args.mandatory, args.min_version)
    publish_github_release(token, args.github_repo, version, args.notes, dist_dir)
    refresh_cloudflare_portal(args.cloudflare_url)

    log("\n==============================================================")
    log(f"  HOAN TAT PHAT HANH PQT DESK v{version}!")
    log(f"  Trang tai & lich su: {args.cloudflare_url}/")
    log("==============================================================")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"\n[LOI] {exc}", file=sys.stderr, flush=True)
        sys.exit(1)
