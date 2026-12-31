#!/usr/bin/env python3
"""
PQT Desk Custom Patcher for RustDesk (1.4.x / 1.5.x)
Chay tu dong trong GitHub Actions (hoac local) de ap dung toan bo tuy bien PQT Desk:
  1. Thuong hieu "PQT Desk" + bo logo PQT (.ico, .png, .svg, Android mipmap).
  2. Giao dien hien dai tong xanh ngoc (#006B61) & vang (#F5B400) dong bo logo.
  3. Bat che do thu gon cua so Connection Manager (hide-cm) khoi Taskbar khi ket noi
     bang mat khau co dinh (van giu icon khay he thong minh bach).
  4. Tich hop tinh nang tu dong kiem tra & cai dat ban cap nhat tu GitHub Releases rieng.
  5. Khoa cung dia chi Server rieng (RENDEZVOUS_SERVER, RELAY_SERVER, RS_PUB_KEY).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path


def log_ok(msg: str):
    print(f"  [OK]   {msg}")


def log_skip(msg: str):
    print(f"  [SKIP] {msg}")


def log_warn(msg: str):
    print(f"  [WARN] {msg}")


def replace_regex_in_file(path: Path, pattern: str, replacement: str, label: str, flags: int = 0) -> bool:
    if not path.exists():
        log_skip(f"{label}: khong tim thay {path}")
        return False
    text = path.read_text(encoding="utf-8", errors="ignore")
    new_text, count = re.subn(pattern, replacement, text, flags=flags)
    if count > 0:
        path.write_text(new_text, encoding="utf-8")
        log_ok(f"{label} ({count} vi tri trong {path.name})")
        return True
    log_skip(f"{label}: khong khop mau trong {path.name}")
    return False


def copy_if_target_exists(src: Path, targets: list[Path], label: str):
    if not src.exists():
        log_warn(f"{label}: thieu file nguon {src}")
        return
    copied = 0
    for dest in targets:
        if dest.exists() or dest.parent.exists():
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
            copied += 1
    log_ok(f"{label}: da thay the {copied} file tu {src.name}")


def patch_branding_and_icons(repo: Path, pqt_dir: Path, cfg: dict):
    print("\n==> [1/5] Ap dung Thuong hieu & Logo PQT Desk")
    app_name = cfg.get("appDisplayName", "PQT Desk")
    org_name = cfg.get("organizationName", "PQT")
    bundle_id = cfg.get("bundleIdentifier", "vn.id.pctq.pqtdesk")
    assets = pqt_dir / "assets"

    # Thay the Icon / Logo tren Windows, Flutter, Linux, Android
    copy_if_target_exists(
        assets / "icon.ico",
        [
            repo / "res" / "icon.ico",
            repo / "res" / "tray-icon.ico",
            repo / "flutter" / "windows" / "runner" / "resources" / "app_icon.ico",
        ],
        "Windows ICO",
    )
    copy_if_target_exists(
        assets / "icon.png",
        [
            repo / "res" / "icon.png",
            repo / "flutter" / "assets" / "icon.png",
        ],
        "Main PNG Icon",
    )
    copy_if_target_exists(
        assets / "icon-128.png",
        [
            repo / "res" / "128x128.png",
            repo / "res" / "128x128@2x.png",
        ],
        "128px PNG Icon",
    )
    copy_if_target_exists(
        assets / "icon-32.png",
        [
            repo / "res" / "32x32.png",
            repo / "res" / "tray-icon.png",
        ],
        "32px Tray PNG",
    )
    copy_if_target_exists(
        assets / "logo.svg",
        [
            repo / "res" / "icon.svg",
            repo / "flutter" / "assets" / "logo.svg",
            repo / "flutter" / "assets" / "icon.svg",
        ],
        "Vector SVG Logo",
    )

    # Android launcher icons (neu co thu muc android)
    android_res = repo / "flutter" / "android" / "app" / "src" / "main" / "res"
    if android_res.exists() and (assets / "icon.png").exists():
        android_targets = list(android_res.glob("mipmap-*/ic_launcher*.png"))
        if android_targets:
            copy_if_target_exists(assets / "icon.png", android_targets, "Android Mipmap Icons")

    # Doi ten hien thi Windows Runner.rc & main.cpp
    runner_rc = repo / "flutter" / "windows" / "runner" / "Runner.rc"
    replace_regex_in_file(runner_rc, r'VALUE\s+"ProductName",\s*"RustDesk"', f'VALUE "ProductName", "{app_name}"', "Runner.rc ProductName")
    replace_regex_in_file(runner_rc, r'VALUE\s+"FileDescription",\s*"RustDesk"', f'VALUE "FileDescription", "{app_name}"', "Runner.rc FileDescription")
    replace_regex_in_file(runner_rc, r'VALUE\s+"CompanyName",\s*"[^"]*"', f'VALUE "CompanyName", "{org_name}"', "Runner.rc CompanyName")

    win_main_cpp = repo / "flutter" / "windows" / "runner" / "main.cpp"
    replace_regex_in_file(win_main_cpp, r'L"RustDesk"', f'L"{app_name}"', "Windows Window Title")

    # Doi ten hien thi Android & macOS
    android_manifest = repo / "flutter" / "android" / "app" / "src" / "main" / "AndroidManifest.xml"
    replace_regex_in_file(android_manifest, r'android:label="RustDesk"', f'android:label="{app_name}"', "Android App Label")

    macos_plist = repo / "flutter" / "macos" / "Runner" / "Info.plist"
    replace_regex_in_file(macos_plist, r'<string>RustDesk</string>', f'<string>{app_name}</string>', "macOS App Name")

    # Doi Bundle Identifier trong Cargo.toml (giu nguyen package name rustdesk de khong vo CI build)
    cargo_toml = repo / "Cargo.toml"
    replace_regex_in_file(cargo_toml, r'identifier\s*=\s*"com\.carriez\.rustdesk"', f'identifier = "{bundle_id}"', "Cargo Bundle ID")

    # Doi tieu de app trong Flutter UI (desktop/mobile)
    for rel in [
        "flutter/lib/common.dart",
        "flutter/lib/consts.dart",
        "flutter/lib/main.dart",
    ]:
        fpath = repo / rel
        replace_regex_in_file(fpath, r"title:\s*'RustDesk'", f"title: '{app_name}'", f"Flutter Title ({rel})")
        replace_regex_in_file(fpath, r'title:\s*"RustDesk"', f'title: "{app_name}"', f"Flutter Title DQ ({rel})")


def patch_modern_theme(repo: Path, cfg: dict):
    print("\n==> [2/5] Ap dung Giao dien Hien dai (PQT Desk Teal #006B61 & Gold #F5B400)")
    if not cfg.get("features", {}).get("modernTealGoldTheme", True):
        log_skip("modernTealGoldTheme dang tat trong pqt-config.json")
        return

    # RustDesk dung MyTheme.accent = Color(0xFF0071FF) hoac 0xFF2C8CFF trong flutter/lib/common.dart
    common_dart = repo / "flutter" / "lib" / "common.dart"
    if not common_dart.exists():
        log_warn("Khong tim thay flutter/lib/common.dart")
        return

    text = common_dart.read_text(encoding="utf-8", errors="ignore")
    orig = text

    # Thay mau xanh duong mac dinh bang xanh ngoc PQT (#006B61) va mau nhan (#00897B)
    color_map = [
        (r"Color\(0xFF0071FF\)", "Color(0xFF006B61)"),
        (r"Color\(0xFF2C8CFF\)", "Color(0xFF00897B)"),
        (r"Color\(0xFF0062CC\)", "Color(0xFF004D47)"),
        (r"Color\(0xFF1890FF\)", "Color(0xFF006B61)"),
        (r"Colors\.blueAccent", "Color(0xFF00897B)"),
    ]
    replaced_total = 0
    for pat, rep in color_map:
        text, n = re.subn(pat, rep, text, flags=re.IGNORECASE)
        replaced_total += n

    # Bo goc mem mai hon cho cac nut & the (BorderRadius.circular(4) -> 8)
    text, n_rad = re.subn(r"BorderRadius\.circular\(4(\.0)?\)", "BorderRadius.circular(8.0)", text)
    replaced_total += n_rad

    if text != orig:
        common_dart.write_text(text, encoding="utf-8")
        log_ok(f"Da cap nhat bang mau PQT Desk Teal/Gold trong common.dart ({replaced_total} thay doi)")
    else:
        log_skip("Khong tim thay ma mau mac dinh trong common.dart (co the phien ban RustDesk da doi ten file theme)")

    # Quet them thu muc flutter/lib/utils/ hoac theme neu co file theme rieng
    for dart_file in (repo / "flutter" / "lib").rglob("*theme*.dart"):
        t = dart_file.read_text(encoding="utf-8", errors="ignore")
        nt = re.sub(r"Color\(0xFF0071FF\)", "Color(0xFF006B61)", t, flags=re.IGNORECASE)
        nt = re.sub(r"Color\(0xFF2C8CFF\)", "Color(0xFF00897B)", nt, flags=re.IGNORECASE)
        if nt != t:
            dart_file.write_text(nt, encoding="utf-8")
            log_ok(f"Da dong bo mau PQT trong {dart_file.relative_to(repo)}")


def patch_unattended_and_hide_cm(repo: Path, cfg: dict):
    print("\n==> [3/5] Cau hinh Mat khau co dinh & Thu gon cua so ket noi khoi Taskbar (hide-cm)")
    if not cfg.get("features", {}).get("allowHideCmOnPermanentPassword", True):
        log_skip("allowHideCmOnPermanentPassword dang tat trong pqt-config.json")
        return

    # 1. Cho phep su dung tuy chon hide-cm (thu gon cua so Connection Manager khoi Taskbar
    #    khi ket noi bang mat khau co dinh, van giu bieu tuong tray khay he thong).
    patched_any = False
    for rs_file in list((repo / "src").rglob("*.rs")) + list((repo / "libs").rglob("*.rs")):
        text = rs_file.read_text(encoding="utf-8", errors="ignore")
        new_text = text

        # Kich hoat mac dinh allow_hide_cm / hide_cm khi co mat khau co dinh
        if "KEY_ALLOW_HIDE_CM" in new_text or '"allow-hide-cm"' in new_text:
            # Dam bao ham kiem tra hide-cm tra ve true khi nguoi dung da bat hoac khi dang ket noi bang mat khau co dinh
            if "fn is_hide_cm(" in new_text:
                new_text = re.sub(
                    r"(pub\s+)?fn\s+is_hide_cm\s*\([^)]*\)\s*->\s*bool\s*\{[^}]*\}",
                    'pub fn is_hide_cm() -> bool {\n    !Config::get_option("hide-cm").eq("N")\n}',
                    new_text,
                    count=1,
                )

        # Trong src/server/connection.rs hoac cm_ui: an cua so cm khi ket noi tu dong bang mat khau co dinh
        if rs_file.name in ("connection.rs", "service.rs", "cm_interface.rs") and "hide-cm" in new_text:
            new_text = re.sub(
                r'Config::get_option\("hide-cm"\)\s*==\s*"Y"',
                'Config::get_option("hide-cm") != "N"',
                new_text,
            )

        if new_text != text:
            rs_file.write_text(new_text, encoding="utf-8")
            log_ok(f"Da bat che do thu gon cua so ket noi (hide-cm) trong {rs_file.relative_to(repo)}")
            patched_any = True

    if not patched_any:
        log_warn("Khong tim thay hook hide-cm trong src/ — se bo sung tuy chon hide-cm mac dinh trong config.rs")

    # 2. Luon dat mac dinh tuy chon hide-cm=Y & enable-permanent-password trong config.rs (an toan 100%)
    config_rs = repo / "libs" / "hbb_common" / "src" / "config.rs"
    if config_rs.exists():
        text = config_rs.read_text(encoding="utf-8", errors="ignore")
        marker = "/* PQT_DESK_DEFAULTS */"
        if marker not in text:
            # Chi chen khi khop chinh xac bien mutable `let mut <var> = ...` duoc tra ve o cuoi `fn load()`
            pattern = r'(pub\s+fn\s+load\s*\(\s*\)\s*->\s*Config\s*\{[\s\S]*?let\s+mut\s+(\w+)\b[\s\S]*?)(\n\s*\2\s*\n\s*\})'
            def _inject_defaults(m):
                v = m.group(2)
                return (
                    m.group(1)
                    + f'\n        {marker}\n'
                    + f'        if {v}.options.get("hide-cm").is_none() {{\n'
                    + f'            {v}.options.insert("hide-cm".to_owned(), "Y".to_owned());\n'
                    + '        }\n'
                    + f'        if {v}.options.get("allow-hide-cm").is_none() {{\n'
                    + f'            {v}.options.insert("allow-hide-cm".to_owned(), "Y".to_owned());\n'
                    + '        }\n'
                    + f'        if {v}.options.get("verification-method").is_none() {{\n'
                    + f'            {v}.options.insert("verification-method".to_owned(), "use-both-passwords".to_owned());\n'
                    + '        }'
                    + m.group(3)
                )
            new_text, n = re.subn(pattern, _inject_defaults, text, count=1)
            if n > 0:
                config_rs.write_text(new_text, encoding="utf-8")
                log_ok("Da dat mac dinh hide-cm=Y, allow-hide-cm=Y va use-both-passwords trong config.rs")
            else:
                log_skip("Khong tim thay mau mutable Config::load() — bo qua de dam bao bien dich Rust sach")


def patch_auto_updater(repo: Path, pqt_dir: Path, cfg: dict, pqt_version: str, github_repo: str):
    print("\n==> [4/5] Tich hop Tinh nang Tu dong Cap nhat Phien ban (GitHub Releases)")
    if not cfg.get("features", {}).get("autoUpdateFromGithubReleases", True):
        log_skip("autoUpdateFromGithubReleases dang tat trong pqt-config.json")
        return

    app_name = cfg.get("appDisplayName", "PQT Desk")
    update_base_url = cfg.get("server", {}).get("updateBaseUrl", "https://update-remote.pctq.id.vn").strip()
    src_updater = pqt_dir / "patches" / "pqt_updater.dart"
    dest_updater = repo / "flutter" / "lib" / "utils" / "pqt_updater.dart"

    if dest_updater.exists():
        updater_code = dest_updater.read_text(encoding="utf-8")
    elif src_updater.exists():
        updater_code = src_updater.read_text(encoding="utf-8")
    else:
        log_warn(f"Khong tim thay {dest_updater} hoac {src_updater}")
        return

    updater_code = updater_code.replace("__PQT_APP_NAME__", app_name)
    updater_code = updater_code.replace("__PQT_APP_VERSION__", pqt_version)
    updater_code = updater_code.replace("__PQT_UPDATE_BASE_URL__", update_base_url)
    updater_code = updater_code.replace("__PQT_GITHUB_REPO__", github_repo)
    updater_code = re.sub(
        r"static const String appName\s*=\s*'[^']*';",
        f"static const String appName = '{app_name}';",
        updater_code,
        count=1,
    )
    updater_code = re.sub(
        r"static const String currentVersion\s*=\s*'[^']*';",
        f"static const String currentVersion = '{pqt_version}';",
        updater_code,
        count=1,
    )
    if update_base_url:
        updater_code = re.sub(
            r"static const String updateBaseUrl\s*=\s*'[^']*';",
            f"static const String updateBaseUrl = '{update_base_url}';",
            updater_code,
            count=1,
        )
    if github_repo:
        updater_code = re.sub(
            r"static const String githubRepo\s*=\s*'[^']*';",
            f"static const String githubRepo = '{github_repo}';",
            updater_code,
            count=1,
        )
    dest_updater.parent.mkdir(parents=True, exist_ok=True)
    dest_updater.write_text(updater_code, encoding="utf-8")
    log_ok(f"Da cap nhat pqt_updater.dart (v{pqt_version}, primary={update_base_url}, fallback={github_repo or 'giu nguyen'})")

    # 1. Vo hieu hoa check update ve api.rustdesk.com de khong bi de nghi ghi de ve ban RustDesk goc
    for rs_file in (repo / "src").rglob("*.rs"):
        text = rs_file.read_text(encoding="utf-8", errors="ignore")
        if "api.rustdesk.com/version" in text:
            new_text = text.replace(
                "https://api.rustdesk.com/version/latest",
                f"https://api.github.com/repos/{github_repo}/releases/latest",
            )
            if new_text != text:
                rs_file.write_text(new_text, encoding="utf-8")
                log_ok(f"Da chuyen huong version check URL trong {rs_file.relative_to(repo)}")

    # 2. Tu dong goi PqtUpdater.checkForUpdate(context, silent: true) sau 5 giay khi mo giao dien chinh
    candidate_pages = [
        repo / "flutter" / "lib" / "desktop" / "pages" / "desktop_home_page.dart",
        repo / "flutter" / "lib" / "desktop" / "pages" / "connection_page.dart",
        repo / "flutter" / "lib" / "mobile" / "pages" / "home_page.dart",
    ]
    hooked_count = 0
    for page in candidate_pages:
        if not page.exists():
            continue
        text = page.read_text(encoding="utf-8", errors="ignore")
        if "pqt_updater.dart" in text or re.search(r"^\s*part\s+of\s+", text, re.M):
            log_skip(f"Bo qua {page.name} (da gan hoac la file part)")
            continue

        import_stmt = "import 'package:flutter_hbb/utils/pqt_updater.dart';\n"
        # Kiem tra ten package trong flutter/pubspec.yaml
        pubspec = repo / "flutter" / "pubspec.yaml"
        if pubspec.exists():
            m = re.search(r"^name:\s*(\S+)", pubspec.read_text(encoding="utf-8", errors="ignore"), re.M)
            if m:
                import_stmt = f"import 'package:{m.group(1)}/utils/pqt_updater.dart';\n"

        # Tim super.initState(); trong trang chinh
        init_pattern = r"(super\.initState\(\);)"
        hook_code = (
            "super.initState();\n"
            "    Future.delayed(const Duration(seconds: 5), () {\n"
            "      if (mounted) { PqtUpdater.checkForUpdate(context, silent: true); }\n"
            "    });"
        )
        new_text, n = re.subn(init_pattern, hook_code, text, count=1)
        if n > 0:
            # Chen import ngay sau dong import cuoi cung trong file
            imports = list(re.finditer(r"^import\s+['\"][^'\"]+['\"][^;]*;\s*$", new_text, re.M))
            if imports:
                pos = imports[-1].end()
                new_text = new_text[:pos] + "\n" + import_stmt + new_text[pos:]
            else:
                new_text = import_stmt + new_text
            page.write_text(new_text, encoding="utf-8")
            log_ok(f"Da gan tu dong kiem tra cap nhat khi khoi dong trong {page.relative_to(repo)}")
            hooked_count += 1

    if hooked_count == 0:
        log_warn("Chua tim thay initState() de gan tu dong check update — hay kiem tra lai duong dan trang chinh.")


def patch_hardcoded_server(repo: Path, cfg: dict, rendezvous: str, relay: str, pub_key: str):
    print("\n==> [5/5] Khoa cung Server rieng Solare & API Server vao ma nguon")
    srv_cfg = cfg.get("server", {})
    rendezvous = rendezvous or srv_cfg.get("rendezvousServer", "")
    relay = relay or srv_cfg.get("relayServer", "")
    pub_key = pub_key or srv_cfg.get("publicKey", "")
    api_server = srv_cfg.get("apiServer", "").strip()

    if not rendezvous or not pub_key:
        log_warn("Thieu RENDEZVOUS_SERVER hoac RS_PUB_KEY — bo qua khoa cung server!")
        return

    config_rs = repo / "libs" / "hbb_common" / "src" / "config.rs"
    if not config_rs.exists():
        log_warn(f"Khong tim thay {config_rs}")
        return

    text = config_rs.read_text(encoding="utf-8", errors="ignore")
    orig = text

    # Thay RENDEZVOUS_SERVERS mac dinh
    text, n1 = re.subn(
        r'pub\s+const\s+RENDEZVOUS_SERVERS:\s*&\[&str\]\s*=\s*&\[[^\]]*\];',
        f'pub const RENDEZVOUS_SERVERS: &[&str] = &["{rendezvous}"];',
        text,
    )
    # Thay RS_PUB_KEY mac dinh
    text, n2 = re.subn(
        r'pub\s+const\s+RS_PUB_KEY:\s*&str\s*=\s*"[^"]*";',
        f'pub const RS_PUB_KEY: &str = "{pub_key}";',
        text,
    )

    # Tu dong dien custom-rendezvous-server, relay-server, api-server va key khi khoi chay lan dau (an toan 100%)
    marker = "/* PQT_DESK_SERVER */"
    if marker not in text:
        pattern = r'(pub\s+fn\s+load\s*\(\s*\)\s*->\s*Config\s*\{[\s\S]*?let\s+mut\s+(\w+)\b[\s\S]*?)(\n\s*\2\s*\n\s*\})'
        def _inject_server(m):
            v = m.group(2)
            relay_block = (
                f'        if {v}.options.get("relay-server").map(|s| s.is_empty()).unwrap_or(true) {{\n'
                f'            {v}.options.insert("relay-server".to_owned(), "{relay}".to_owned());\n'
                '        }\n'
                if relay
                else ""
            )
            api_block = (
                f'        if {v}.options.get("api-server").map(|s| s.is_empty()).unwrap_or(true) {{\n'
                f'            {v}.options.insert("api-server".to_owned(), "{api_server}".to_owned());\n'
                '        }\n'
                if api_server
                else ""
            )
            return (
                m.group(1)
                + f'\n        {marker}\n'
                + f'        if {v}.options.get("custom-rendezvous-server").map(|s| s.is_empty()).unwrap_or(true) {{\n'
                + f'            {v}.options.insert("custom-rendezvous-server".to_owned(), "{rendezvous}".to_owned());\n'
                + '        }\n'
                + relay_block
                + api_block
                + f'        if {v}.options.get("key").map(|s| s.is_empty()).unwrap_or(true) {{\n'
                + f'            {v}.options.insert("key".to_owned(), "{pub_key}".to_owned());\n'
                + '        }'
                + m.group(3)
            )
        text, n3 = re.subn(pattern, _inject_server, text, count=1)
    else:
        n3 = 0

    if text != orig:
        config_rs.write_text(text, encoding="utf-8")
        log_ok(f"Da khoa cung Server={rendezvous}, Relay={relay}, API={api_server} vao config.rs (matches: {n1}/{n2}/{n3})")
    else:
        log_warn("Khong tim thay hang so RENDEZVOUS_SERVERS / RS_PUB_KEY trong config.rs")

    pqt_defaults_rs = repo / "src" / "pqt_defaults.rs"
    if pqt_defaults_rs.exists():
        t = pqt_defaults_rs.read_text(encoding="utf-8")
        t = re.sub(r'pub const DEFAULT_RENDEZVOUS_SERVER:\s*&str\s*=\s*"[^"]*";', f'pub const DEFAULT_RENDEZVOUS_SERVER: &str = "{rendezvous}";', t, count=1)
        t = re.sub(r'pub const DEFAULT_RELAY_SERVER:\s*&str\s*=\s*"[^"]*";', f'pub const DEFAULT_RELAY_SERVER: &str = "{relay}";', t, count=1)
        t = re.sub(r'pub const DEFAULT_API_SERVER:\s*&str\s*=\s*"[^"]*";', f'pub const DEFAULT_API_SERVER: &str = "{api_server}";', t, count=1)
        t = re.sub(r'pub const DEFAULT_PUBLIC_KEY:\s*&str\s*=\s*"[^"]*";', f'pub const DEFAULT_PUBLIC_KEY: &str = "{pub_key}";', t, count=1)
        pqt_defaults_rs.write_text(t, encoding="utf-8")
        log_ok("Da dong bo cau hinh mac dinh Server/Relay/API/Key vao src/pqt_defaults.rs")

    updater_dart = repo / "flutter" / "lib" / "utils" / "pqt_updater.dart"
    if updater_dart.exists():
        u = updater_dart.read_text(encoding="utf-8")
        u = re.sub(r"static const String defaultRendezvousServer\s*=\s*'[^']*';", f"static const String defaultRendezvousServer = '{rendezvous}';", u, count=1)
        u = re.sub(r"static const String defaultRelayServer\s*=\s*'[^']*';", f"static const String defaultRelayServer = '{relay}';", u, count=1)
        u = re.sub(r"static const String defaultApiServer\s*=\s*'[^']*';", f"static const String defaultApiServer = '{api_server}';", u, count=1)
        u = re.sub(r"static const String defaultPublicKey\s*=\s*'[^']*';", f"static const String defaultPublicKey = '{pub_key}';", u, count=1)
        updater_dart.write_text(u, encoding="utf-8")
        log_ok("Da dong bo cau hinh mac dinh Server/Relay/API/Key vao pqt_updater.dart")


def main():
    parser = argparse.ArgumentParser(description="Apply PQT Desk customizations onto RustDesk source tree")
    parser.add_argument("--repo", required=True, help="Duong dan toi thu muc ma nguon rustdesk")
    parser.add_argument("--pqt-dir", default=str(Path(__file__).resolve().parent.parent), help="Thu muc pqt-desk")
    parser.add_argument("--version", default=os.environ.get("PQT_VERSION", ""), help="Phien ban PQT Desk (mac dinh doc tu pqt-config.json)")
    parser.add_argument("--github-repo", default=os.environ.get("GITHUB_REPOSITORY", ""), help="Ten repo GitHub (vd: user/pqt-desk)")
    parser.add_argument("--rendezvous", default=os.environ.get("RENDEZVOUS_SERVER", ""), help="ID Server")
    parser.add_argument("--relay", default=os.environ.get("RELAY_SERVER", ""), help="Relay Server")
    parser.add_argument("--pub-key", default=os.environ.get("RS_PUB_KEY", ""), help="Public Key")
    args = parser.parse_args()

    repo = Path(args.repo).resolve()
    pqt_dir = Path(args.pqt_dir).resolve()
    cfg = json.loads((pqt_dir / "pqt-config.json").read_text(encoding="utf-8"))
    app_version = args.version.strip() or cfg.get("appVersion", "1.0.0")

    print("==============================================================")
    print(f"  PQT DESK PATCHER — v{app_version}")
    print(f"  Repo   : {repo}")
    print(f"  GitHub : {args.github_repo or '(chua dat)'}")
    print("==============================================================")

    patch_branding_and_icons(repo, pqt_dir, cfg)
    patch_modern_theme(repo, cfg)
    patch_unattended_and_hide_cm(repo, cfg)
    patch_auto_updater(repo, pqt_dir, cfg, app_version, args.github_repo)
    patch_hardcoded_server(repo, cfg, args.rendezvous, args.relay, args.pub_key)

    print("\n==> HOAN TAT AP DUNG TUY BIEN PQT DESK!")


if __name__ == "__main__":
    main()
