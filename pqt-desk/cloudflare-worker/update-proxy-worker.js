/**
 * PQT Desk Update Proxy — Cloudflare Worker (Zero GitHub API Rate-Limit)
 * Custom Domain: https://update-remote.pctq.id.vn
 *
 * Uses GitHub web release redirects + CDN downloads (github.com/releases/latest)
 * instead of api.github.com so shared Cloudflare Worker IPs NEVER hit the 403
 * unauthenticated API rate limit.
 *
 * Endpoints:
 *   GET /                         -> Health check
 *   GET /update-manifest.json     -> Cached latest release metadata (URLs rewritten to this domain)
 *   GET /latest.json              -> Alias of /update-manifest.json
 *   GET /download/:tag/:filename  -> Streams installer binary through Cloudflare Edge
 */

const DEFAULT_REPO = "tienpctq/pqt-desk";
const DEFAULT_CACHE_TTL = 300;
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

    if (url.pathname === "/" || url.pathname === "/health") {
      return jsonResponse({
        ok: true,
        service: "PQT Desk Update Proxy",
        domain: url.origin,
        repo,
      });
    }

    if (
      url.pathname === "/update-manifest.json" ||
      url.pathname === "/latest.json"
    ) {
      return handleManifest(request, url, env, ctx, repo, cacheTtl);
    }

    const dlMatch = url.pathname.match(/^\/download\/([^/]+)\/([^/]+)$/);
    if (dlMatch) {
      const tag = decodeURIComponent(dlMatch[1]);
      const filename = decodeURIComponent(dlMatch[2]);
      return handleDownload(request, env, repo, tag, filename);
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};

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

  // Fallback if HEAD wasn't redirected as expected
  const getRes = await fetch(`https://github.com/${repo}/releases/latest`, {
    method: "GET",
    headers: buildHeaders(env),
    redirect: "follow",
  });
  const finalMatch = (getRes.url || "").match(/\/releases\/tag\/([^/?#]+)/);
  if (finalMatch && finalMatch[1]) {
    return decodeURIComponent(finalMatch[1]).trim();
  }
  return null;
}

async function handleManifest(request, url, env, ctx, repo, cacheTtl) {
  const bypassCache = url.searchParams.get("nocache") === "1";
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/update-manifest.json`, {
    method: "GET",
  });

  if (!bypassCache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const tag = await resolveLatestTag(env, repo);
  if (!tag) {
    return jsonResponse({ error: "Could not resolve latest release tag" }, 502);
  }
  const version = tag.replace(/^[vV]/, "");
  const dlBase = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;

  // 1. Try direct update-manifest.json attached by pqt-desk-build.yml (v1.0.1+)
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

  // 2. Fallback for older releases without update-manifest.json: read expanded_assets HTML (no API rate limit)
  let discoveredFiles = [];
  if (!upstreamManifest || !upstreamManifest.assets || Object.keys(upstreamManifest.assets).length === 0) {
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

  // Optional SHA256SUMS.txt fallback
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
    `${url.origin}/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;

  if (upstreamManifest && upstreamManifest.assets && typeof upstreamManifest.assets === "object") {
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

  const payload = {
    version: (upstreamManifest && upstreamManifest.version) || version,
    tag_name: tag,
    release_title: `PQT Desk ${tag}`,
    mandatory: Boolean(upstreamManifest && upstreamManifest.mandatory === true),
    min_version:
      (upstreamManifest && typeof upstreamManifest.min_version === "string"
        ? upstreamManifest.min_version.trim()
        : "") || "",
    release_notes:
      (upstreamManifest && typeof upstreamManifest.release_notes === "string"
        ? upstreamManifest.release_notes.trim()
        : "") || "",
    html_url: `${url.origin}/`,
    assets: manifestAssets,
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

async function handleDownload(request, env, repo, tag, filename) {
  if (!TAG_RE.test(tag) || !FILE_RE.test(filename)) {
    return jsonResponse({ error: "Invalid tag or filename" }, 400);
  }

  const upstreamUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
  const reqHeaders = buildHeaders(env);
  const range = request.headers.get("Range");
  if (range) {
    reqHeaders.set("Range", range);
  }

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

function buildHeaders(env) {
  const headers = new Headers({
    "User-Agent": "PQT-Desk-Cloudflare-Update-Proxy/1.1",
  });
  if (env.GITHUB_TOKEN && String(env.GITHUB_TOKEN).trim()) {
    headers.set("Authorization", `Bearer ${String(env.GITHUB_TOKEN).trim()}`);
  }
  return headers;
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
