/**
 * PQT Desk Download Portal & Update Proxy — Cloudflare Worker (Zero GitHub API Rate-Limit)
 * Custom Domain: https://update-remote.pctq.id.vn
 *
 * Uses GitHub web feeds & CDN redirects (releases.atom, releases/latest, releases/download)
 * instead of api.github.com so shared Cloudflare Worker IPs NEVER hit 403 rate limits.
 *
 * Endpoints:
 *   GET /                         -> Trang Tai ve & Lich su phien ban PQT Desk (HTML)
 *   GET /health                   -> Health check JSON
 *   GET /update-manifest.json     -> Metadata phien ban moi nhat (cho app tu dong cap nhat)
 *   GET /latest.json              -> Alias cua /update-manifest.json
 *   GET /releases.json            -> Danh sach lich su tat ca phien ban (JSON)
 *   GET /refresh                  -> Lam moi cache Cloudflare ngay sau khi phat hanh ban moi
 *   GET /download/:tag/:filename  -> Stream file .exe / .apk truc tiep qua Cloudflare Edge
 */

const DEFAULT_REPO = "tienpctq/pqt-desk";
const DEFAULT_CACHE_TTL = 300;
const MAX_HISTORY_ITEMS = 15;
const TAG_RE = /^v?[0-9A-Za-z._-]{1,64}$/;
const FILE_RE = /^[0-9A-Za-z._-]{1,128}$/;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const repo = (env.GITHUB_REPO || DEFAULT_REPO).trim();
    const cacheTtl = Math.max(
      30,
      parseInt(env.CACHE_TTL_SEC || String(DEFAULT_CACHE_TTL), 10) || DEFAULT_CACHE_TTL
    );

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ error: "Method not allowed" }, 405);
    }

    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/health") {
      return jsonResponse({
        ok: true,
        service: "PQT Desk Download Portal & Update Proxy",
        domain: url.origin,
        repo,
      });
    }

    if (path === "/") {
      return new Response(renderPortalHtml(url.origin), {
        status: 200,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "public, max-age=60",
        },
      });
    }

    if (path === "/refresh") {
      return handleRefresh(url, env, ctx, repo, cacheTtl);
    }

    if (path === "/releases.json") {
      return handleReleasesList(url, env, ctx, repo, cacheTtl);
    }

    if (path === "/update-manifest.json" || path === "/latest.json") {
      return handleLatestManifest(url, env, ctx, repo, cacheTtl);
    }

    const dlMatch = path.match(/^\/download\/([^/]+)\/([^/]+)$/);
    if (dlMatch) {
      const tag = decodeURIComponent(dlMatch[1]);
      const filename = decodeURIComponent(dlMatch[2]);
      return handleDownload(request, env, repo, tag, filename);
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};

// ============================================================================
// Release Discovery (Zero api.github.com calls — never hits 403 rate limit)
// ============================================================================

async function fetchReleaseAtomEntries(env, repo) {
  const res = await fetch(`https://github.com/${repo}/releases.atom`, {
    headers: buildHeaders(env),
    redirect: "follow",
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const entries = [];
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = entryRe.exec(xml)) !== null && entries.length < MAX_HISTORY_ITEMS) {
    const block = m[1];
    const tagMatch = block.match(/\/releases\/tag\/([^"&<\s]+)/);
    if (!tagMatch || !tagMatch[1]) continue;
    const tag = decodeURIComponent(tagMatch[1]).trim();
    const updatedMatch = block.match(/<updated>([^<]+)<\/updated>/);
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/);
    const contentMatch = block.match(/<content[^>]*>([\s\S]*?)<\/content>/);
    entries.push({
      tag,
      title: titleMatch ? decodeXmlEntities(titleMatch[1]).trim() : `PQT Desk ${tag}`,
      published_at: updatedMatch ? updatedMatch[1].trim() : "",
      atom_notes: contentMatch ? stripHtml(decodeXmlEntities(contentMatch[1])).trim() : "",
    });
  }
  return entries;
}

async function resolveLatestTag(env, repo) {
  const res = await fetch(`https://github.com/${repo}/releases/latest`, {
    method: "HEAD",
    headers: buildHeaders(env),
    redirect: "manual",
  });
  const loc = res.headers.get("location") || "";
  const match = loc.match(/\/releases\/tag\/([^/?#]+)/);
  if (match && match[1]) {
    return decodeURIComponent(match[1]).trim();
  }
  const getRes = await fetch(`https://github.com/${repo}/releases/latest`, {
    method: "GET",
    headers: buildHeaders(env),
    redirect: "follow",
  });
  const finalMatch = (getRes.url || "").match(/\/releases\/tag\/([^/?#]+)/);
  return finalMatch && finalMatch[1] ? decodeURIComponent(finalMatch[1]).trim() : null;
}

async function buildReleaseRecord(urlOrigin, env, repo, tag, meta = {}) {
  const version = tag.replace(/^[vV]/, "");
  const dlBase = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;

  let upstreamManifest = null;
  const manifestRes = await fetch(`${dlBase}/update-manifest.json`, {
    headers: buildHeaders(env),
    redirect: "follow",
  });
  if (manifestRes.ok) {
    try {
      upstreamManifest = await manifestRes.json();
    } catch (_) {}
  }

  let discoveredFiles = [];
  if (
    !upstreamManifest ||
    !upstreamManifest.assets ||
    Object.keys(upstreamManifest.assets).length === 0
  ) {
    const assetsRes = await fetch(
      `https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`,
      { headers: buildHeaders(env), redirect: "follow" }
    );
    if (assetsRes.ok) {
      const html = await assetsRes.text();
      const re = /\/releases\/download\/[^/"\s<>]+\/([^/"\s<>?]+)/g;
      const seen = new Set();
      let m;
      while ((m = re.exec(html)) !== null) {
        const fname = decodeURIComponent(m[1]).trim();
        if (fname && !seen.has(fname)) {
          seen.add(fname);
          discoveredFiles.push(fname);
        }
      }
    }
  }

  const shaMap = {};
  if (discoveredFiles.some((f) => f.toLowerCase() === "sha256sums.txt")) {
    const sumsRes = await fetch(`${dlBase}/SHA256SUMS.txt`, {
      headers: buildHeaders(env),
      redirect: "follow",
    });
    if (sumsRes.ok) {
      const text = await sumsRes.text();
      for (const rawLine of text.split(/\r?\n/)) {
        const m = rawLine.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
        if (m) {
          const base = m[2].trim().split(/[/\\]/).pop().toLowerCase();
          shaMap[base] = m[1].toLowerCase();
        }
      }
    }
  }

  const manifestAssets = {};
  const proxyDownloadUrl = (name) =>
    `${urlOrigin}/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;

  if (
    upstreamManifest &&
    upstreamManifest.assets &&
    typeof upstreamManifest.assets === "object"
  ) {
    for (const [platformKey, entry] of Object.entries(upstreamManifest.assets)) {
      if (!entry || !entry.name) continue;
      const name = String(entry.name);
      manifestAssets[platformKey] = {
        name,
        sha256: typeof entry.sha256 === "string" ? entry.sha256.trim().toLowerCase() : "",
        size: typeof entry.size === "number" ? entry.size : null,
        download_url: proxyDownloadUrl(name),
      };
    }
  } else {
    const pick = (pred) => discoveredFiles.find((f) => pred(f.toLowerCase()));
    const addDiscovered = (key, name) => {
      if (!name) return;
      manifestAssets[key] = {
        name,
        sha256: shaMap[name.toLowerCase()] || "",
        size: null,
        download_url: proxyDownloadUrl(name),
      };
    };
    addDiscovered(
      "windows_x64",
      pick((n) => n.endsWith(".exe") && n.includes("x86_64")) ||
        pick((n) => n.endsWith(".exe"))
    );
    addDiscovered(
      "android_arm64",
      pick(
        (n) =>
          n.endsWith(".apk") &&
          (n.includes("aarch64") || n.includes("arm64") || n.includes("universal"))
      ) || pick((n) => n.endsWith(".apk"))
    );
    addDiscovered("macos", pick((n) => n.endsWith(".dmg")));
    addDiscovered("linux", pick((n) => n.endsWith(".deb") || n.endsWith(".appimage")));
  }

  const notesFromManifest =
    upstreamManifest && typeof upstreamManifest.release_notes === "string"
      ? upstreamManifest.release_notes.trim()
      : "";

  return {
    version: (upstreamManifest && upstreamManifest.version) || version,
    tag_name: tag,
    release_title: meta.title || `PQT Desk ${tag}`,
    published_at:
      (upstreamManifest && upstreamManifest.published_at) || meta.published_at || "",
    mandatory: Boolean(upstreamManifest && upstreamManifest.mandatory === true),
    min_version:
      (upstreamManifest && typeof upstreamManifest.min_version === "string"
        ? upstreamManifest.min_version.trim()
        : "") || "",
    release_notes: notesFromManifest || meta.atom_notes || "",
    html_url: `${urlOrigin}/`,
    assets: manifestAssets,
  };
}

// ============================================================================
// Route Handlers
// ============================================================================

async function handleLatestManifest(url, env, ctx, repo, cacheTtl) {
  const bypassCache = url.searchParams.get("nocache") === "1";
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/update-manifest.json`, { method: "GET" });

  if (!bypassCache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const tag = await resolveLatestTag(env, repo);
  if (!tag) {
    return jsonResponse({ error: "Could not resolve latest release tag" }, 502);
  }

  const payload = await buildReleaseRecord(url.origin, env, repo, tag);
  const response = new Response(JSON.stringify(payload, null, 2) + "\n", {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${cacheTtl}`,
      ...corsHeaders(),
    },
  });

  if (!bypassCache) {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }
  return response;
}

async function handleReleasesList(url, env, ctx, repo, cacheTtl) {
  const bypassCache = url.searchParams.get("nocache") === "1";
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/releases.json`, { method: "GET" });

  if (!bypassCache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const entries = await fetchReleaseAtomEntries(env, repo);
  if (entries.length === 0) {
    const fallbackTag = await resolveLatestTag(env, repo);
    if (fallbackTag) {
      entries.push({ tag: fallbackTag, title: `PQT Desk ${fallbackTag}`, published_at: "", atom_notes: "" });
    }
  }

  const releases = await Promise.all(
    entries.map((e) => buildReleaseRecord(url.origin, env, repo, e.tag, e))
  );

  const payload = {
    app: "PQT Desk",
    domain: url.origin,
    updated_at: new Date().toISOString(),
    total: releases.length,
    latest: releases[0] || null,
    releases,
  };

  const response = new Response(JSON.stringify(payload, null, 2) + "\n", {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=${cacheTtl}`,
      ...corsHeaders(),
    },
  });

  if (!bypassCache) {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }
  return response;
}

async function handleRefresh(url, env, ctx, repo, cacheTtl) {
  const cache = caches.default;
  const manifestKey = new Request(`${url.origin}/update-manifest.json`, { method: "GET" });
  const releasesKey = new Request(`${url.origin}/releases.json`, { method: "GET" });
  await Promise.all([cache.delete(manifestKey), cache.delete(releasesKey)]);

  const freshManifestUrl = new URL(`${url.origin}/update-manifest.json`);
  const freshReleasesUrl = new URL(`${url.origin}/releases.json`);
  const [mRes, rRes] = await Promise.all([
    handleLatestManifest(freshManifestUrl, env, ctx, repo, cacheTtl),
    handleReleasesList(freshReleasesUrl, env, ctx, repo, cacheTtl),
  ]);

  let latestVersion = "";
  try {
    const data = await mRes.clone().json();
    latestVersion = data.version || "";
  } catch (_) {}

  return jsonResponse({
    ok: true,
    refreshed: true,
    latest_version: latestVersion,
    manifest_status: mRes.status,
    releases_status: rRes.status,
  });
}

async function handleDownload(request, env, repo, tag, filename) {
  if (!TAG_RE.test(tag) || !FILE_RE.test(filename)) {
    return jsonResponse({ error: "Invalid tag or filename" }, 400);
  }

  const upstreamUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
  const reqHeaders = buildHeaders(env);
  const range = request.headers.get("Range");
  if (range) reqHeaders.set("Range", range);

  const upstreamRes = await fetch(upstreamUrl, {
    method: request.method,
    headers: reqHeaders,
    redirect: "follow",
  });

  if (!upstreamRes.ok && upstreamRes.status !== 206) {
    return jsonResponse(
      { error: "Installer file not found", status: upstreamRes.status },
      upstreamRes.status === 404 ? 404 : 502
    );
  }

  const outHeaders = new Headers();
  for (const h of [
    "Content-Type",
    "Content-Length",
    "Content-Range",
    "Accept-Ranges",
    "ETag",
    "Last-Modified",
  ]) {
    const v = upstreamRes.headers.get(h);
    if (v) outHeaders.set(h, v);
  }
  if (!outHeaders.has("Content-Type")) {
    outHeaders.set("Content-Type", "application/octet-stream");
  }
  outHeaders.set("Content-Disposition", `attachment; filename="${filename}"`);
  outHeaders.set("Cache-Control", "public, max-age=86400");
  for (const [k, v] of Object.entries(corsHeaders())) {
    outHeaders.set(k, v);
  }

  return new Response(request.method === "HEAD" ? null : upstreamRes.body, {
    status: upstreamRes.status,
    headers: outHeaders,
  });
}

// ============================================================================
// Helpers
// ============================================================================

function buildHeaders(env) {
  const headers = new Headers({
    "User-Agent": "PQT-Desk-Cloudflare-Update-Portal/2.0",
  });
  if (env.GITHUB_TOKEN && String(env.GITHUB_TOKEN).trim()) {
    headers.set("Authorization", `Bearer ${String(env.GITHUB_TOKEN).trim()}`);
  }
  return headers;
}

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n");
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2) + "\n", {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(),
    },
  });
}

// ============================================================================
// Download Portal & Version History UI (GET /)
// ============================================================================

function renderPortalHtml(origin) {
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PQT Desk — Tải về & Lịch sử Phiên bản</title>
<style>
  :root {
    --teal:#006B61; --teal2:#00897B; --tealDark:#003E3A; --gold:#F5B400;
    --bg:#0d1518; --card:#142025; --card2:#19282e; --border:#243942;
    --text:#eaf4f3; --muted:#95b3af;
  }
  * { box-sizing:border-box; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
  body { margin:0; background:var(--bg); color:var(--text); line-height:1.5; }
  header {
    background:linear-gradient(135deg, var(--tealDark), var(--teal));
    border-bottom:2px solid var(--gold);
    padding:18px 24px;
  }
  .wrap { max-width:980px; margin:0 auto; }
  .head-row { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
  .brand { display:flex; align-items:center; gap:12px; }
  .logo-badge {
    width:42px; height:42px; border-radius:10px; background:var(--tealDark);
    border:2px solid var(--gold); display:flex; align-items:center; justify-content:center;
    font-weight:800; color:#fff; letter-spacing:.5px; font-size:14px;
  }
  .brand h1 { margin:0; font-size:20px; }
  .brand p { margin:2px 0 0; font-size:12.5px; color:#cfe9e6; }
  .pill {
    display:inline-flex; align-items:center; gap:6px; padding:4px 10px;
    border-radius:999px; font-size:12px; font-weight:700;
  }
  .pill-new { background:var(--gold); color:var(--tealDark); }
  .pill-req { background:#c62828; color:#fff; }
  .pill-ver { background:#1e343a; color:#b2dfdb; border:1px solid #2c4c54; }
  main { padding:24px 16px 48px; }
  .hero {
    background:linear-gradient(145deg, #132528, #101c20);
    border:1px solid #25464c; border-radius:16px; padding:24px; margin-bottom:24px;
    box-shadow:0 10px 30px rgba(0,0,0,.28);
  }
  .hero-top { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; flex-wrap:wrap; }
  .hero h2 { margin:0 0 6px; font-size:22px; }
  .meta { color:var(--muted); font-size:13px; margin-bottom:14px; }
  .notes {
    background:#0c1417; border:1px solid var(--border); border-radius:10px;
    padding:12px 14px; font-size:13.5px; white-space:pre-wrap; margin:12px 0 18px;
  }
  .btn-row { display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
  .btn {
    display:inline-flex; align-items:center; gap:8px; text-decoration:none;
    padding:11px 18px; border-radius:10px; font-weight:700; font-size:14px;
    cursor:pointer; border:none; transition:transform .1s ease, opacity .15s ease;
  }
  .btn:hover { opacity:.92; transform:translateY(-1px); }
  .btn-gold { background:var(--gold); color:var(--tealDark); }
  .btn-teal { background:var(--teal); color:#fff; }
  .btn-ghost { background:#1c2d33; color:var(--text); border:1px solid var(--border); font-size:12.5px; padding:7px 12px; }
  .sha-box {
    margin-top:12px; font-family:Consolas,monospace; font-size:12px; color:var(--muted);
    word-break:break-all; display:flex; align-items:center; gap:8px; flex-wrap:wrap;
  }
  .section-head { display:flex; justify-content:space-between; align-items:center; margin:24px 0 12px; }
  .section-head h3 { margin:0; font-size:16.5px; color:var(--gold); }
  .rel-card {
    background:var(--card); border:1px solid var(--border); border-radius:12px;
    padding:16px 18px; margin-bottom:12px;
  }
  .rel-head { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; }
  .rel-title { display:flex; align-items:center; gap:8px; font-weight:700; font-size:15.5px; }
  .rel-notes { color:#d2e6e4; font-size:13px; margin:8px 0 12px; white-space:pre-wrap; }
  .rel-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
  .info-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:12px; margin-top:24px; }
  .info-card { background:var(--card2); border:1px solid var(--border); border-radius:12px; padding:14px 16px; font-size:13px; }
  .info-card b { color:var(--gold); display:block; margin-bottom:4px; }
  .loading { text-align:center; padding:40px; color:var(--muted); }
  footer { text-align:center; color:var(--muted); font-size:12px; margin-top:32px; }
</style>
</head>
<body>
<header>
  <div class="wrap head-row">
    <div class="brand">
      <div class="logo-badge">PQT</div>
      <div>
        <h1>PQT Desk — Cổng Tải về & Cập nhật</h1>
        <p>Phần mềm điều khiển từ xa nội bộ • Tải trực tiếp qua Cloudflare (${origin})</p>
      </div>
    </div>
    <button class="btn btn-ghost" onclick="loadReleases(true)">↻ Làm mới danh sách</button>
  </div>
</header>

<main class="wrap">
  <div id="heroArea" class="hero">
    <div class="loading">Đang tải thông tin phiên bản mới nhất...</div>
  </div>

  <div class="section-head">
    <h3>Lịch sử các phiên bản</h3>
    <span id="countLabel" class="meta" style="margin:0;"></span>
  </div>
  <div id="historyArea">
    <div class="loading">Đang tải lịch sử phiên bản...</div>
  </div>

  <div class="info-grid">
    <div class="info-card">
      <b>Cài đặt mới trên máy tính Windows</b>
      Tải file <code>.exe</code> ở trên, mở lên và bấm <b>Cài đặt (Install)</b>. Ứng dụng đã cấu hình sẵn server riêng và tự động nhận bản cập nhật mới.
    </div>
    <div class="info-card">
      <b>Máy đã cài PQT Desk</b>
      Không cần tải thủ công — mở PQT Desk hoặc vào <b>Cài đặt → Giới thiệu → Kiểm tra cập nhật</b> để tự động tải, kiểm tra SHA-256 và cài đè.
    </div>
    <div class="info-card">
      <b>Cổng API & Đồng bộ Sổ địa chỉ</b>
      Quản trị tài khoản & đồng bộ danh sách máy tại <a href="https://api-remote.pctq.id.vn/" style="color:#4db6ac;">api-remote.pctq.id.vn</a>.
    </div>
  </div>

  <footer>PQT Desk Update Portal • Cloudflare Edge Proxy</footer>
</main>

<script>
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtSize = (b) => b ? (b / (1024 * 1024)).toFixed(2) + ' MB' : '';
const fmtDate = (iso) => {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('vi-VN', { hour12: false });
  } catch { return iso; }
};
function copyText(txt, btn) {
  navigator.clipboard.writeText(txt).then(() => {
    const old = btn.textContent;
    btn.textContent = '✓ Đã sao chép';
    setTimeout(() => btn.textContent = old, 1500);
  });
}

async function loadReleases(forceRefresh = false) {
  try {
    const url = forceRefresh ? '/releases.json?nocache=1' : '/releases.json';
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const list = Array.isArray(data.releases) ? data.releases : [];
    document.getElementById('countLabel').textContent = 'Tổng cộng ' + list.length + ' phiên bản';

    if (list.length === 0) {
      document.getElementById('heroArea').innerHTML = '<div class="loading">Chưa có bản phát hành nào.</div>';
      document.getElementById('historyArea').innerHTML = '';
      return;
    }

    const latest = list[0];
    const win = latest.assets && latest.assets.windows_x64;
    const apk = latest.assets && latest.assets.android_arm64;
    document.getElementById('heroArea').innerHTML = \`
      <div class="hero-top">
        <div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px;">
            <span class="pill pill-new">MỚI NHẤT</span>
            <span class="pill pill-ver">v\${esc(latest.version)}</span>
            \${latest.mandatory ? '<span class="pill pill-req">BẮT BUỘC CẬP NHẬT</span>' : ''}
          </div>
          <h2>PQT Desk v\${esc(latest.version)}</h2>
          <div class="meta">
            \${latest.published_at ? 'Phát hành: ' + esc(fmtDate(latest.published_at)) : ''}
            \${win && win.size ? ' • Dung lượng: ' + esc(fmtSize(win.size)) : ''}
          </div>
        </div>
      </div>
      \${latest.release_notes ? '<div class="notes">' + esc(latest.release_notes) + '</div>' : ''}
      <div class="btn-row">
        \${win ? '<a class="btn btn-gold" href="' + esc(win.download_url) + '">⬇ Tải cho Windows 64-bit (' + esc(win.name) + ')</a>' : ''}
        \${apk ? '<a class="btn btn-teal" href="' + esc(apk.download_url) + '">⬇ Tải cho Android (.apk)</a>' : ''}
        <a class="btn btn-ghost" href="/update-manifest.json" target="_blank">JSON Manifest</a>
      </div>
      \${win && win.sha256 ? '<div class="sha-box"><span>SHA-256: ' + esc(win.sha256) + '</span><button class="btn btn-ghost" data-s="' + esc(win.sha256) + '" onclick="copyText(this.dataset.s, this)">Sao chép</button></div>' : ''}
    \`;

    document.getElementById('historyArea').innerHTML = list.map((r, idx) => {
      const rw = r.assets && r.assets.windows_x64;
      const ra = r.assets && r.assets.android_arm64;
      return \`<div class="rel-card">
        <div class="rel-head">
          <div class="rel-title">
            <span>PQT Desk v\${esc(r.version)}</span>
            \${idx === 0 ? '<span class="pill pill-new">Mới nhất</span>' : ''}
            \${r.mandatory ? '<span class="pill pill-req">Bắt buộc</span>' : ''}
          </div>
          <div class="meta" style="margin:0;">
            \${r.published_at ? esc(fmtDate(r.published_at)) : ''}
            \${rw && rw.size ? ' • ' + esc(fmtSize(rw.size)) : ''}
          </div>
        </div>
        \${r.release_notes ? '<div class="rel-notes">' + esc(r.release_notes) + '</div>' : '<div class="rel-notes" style="color:var(--muted);">Không có ghi chú phát hành.</div>'}
        <div class="rel-actions">
          \${rw ? '<a class="btn btn-teal" style="padding:7px 14px;font-size:13px;" href="' + esc(rw.download_url) + '">⬇ Windows (.exe)</a>' : ''}
          \${ra ? '<a class="btn btn-ghost" href="' + esc(ra.download_url) + '">⬇ Android (.apk)</a>' : ''}
          \${rw && rw.sha256 ? '<span style="font-family:Consolas,monospace;font-size:11.5px;color:var(--muted);">SHA-256: ' + esc(rw.sha256.slice(0, 16)) + '...</span><button class="btn btn-ghost" data-s="' + esc(rw.sha256) + '" onclick="copyText(this.dataset.s, this)">Copy SHA-256</button>' : ''}
        </div>
      </div>\`;
    }).join('');
  } catch (e) {
    document.getElementById('heroArea').innerHTML = '<div class="loading" style="color:#ff8a80;">Lỗi tải danh sách phiên bản: ' + esc(e.message) + '</div>';
  }
}

loadReleases(false);
</script>
</body>
</html>`;
}
