/**
 * PQT Desk RustDesk-Compatible API Server — Cloudflare Worker + D1 (Free Tier)
 * Custom Domain: https://api-remote.pctq.id.vn
 *
 * Binding required in Cloudflare Worker Settings -> Bindings:
 *   D1 database binding name: DB
 *
 * Optional Environment Variables (Settings -> Variables and Secrets):
 *   ADMIN_USERNAME (default: "admin")
 *   ADMIN_PASSWORD (default: "PqtDesk@2026" — please change in Web Console after first login!)
 *   TOKEN_TTL_DAYS (default: "90")
 *
 * Compatible with RustDesk 1.4.x / 1.5.x (PQT Desk) client API:
 *   - Login / Logout / CurrentUser / Login-Options
 *   - Personal Address Book & Shared Address Books (peers, tags, aliases, notes, passwords)
 *   - Accessible Device Groups, Users & Registered Devices
 *   - Sysinfo / Heartbeat / Audit endpoints
 *   - Built-in Web Admin Console at GET /
 */

const TOKEN_DEFAULT_DAYS = 90;
const PBKDF2_ITERATIONS = 100000;
let _schemaReady = false;

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/health") {
      return jsonRes({
        ok: true,
        service: "PQT Desk API Server",
        d1_bound: Boolean(env.DB),
      });
    }

    if (path === "/" && request.method === "GET") {
      return new Response(renderAdminHtml(), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (!env.DB) {
      return jsonRes(
        {
          error:
            "Chưa gắn D1 Database (binding name = DB) trong Worker Settings -> Bindings.",
        },
        500
      );
    }

    try {
      await ensureSchemaAndAdmin(env);
      return await routeRequest(request, url, path, env);
    } catch (err) {
      console.error("[PQT-API] Unhandled error:", err);
      return jsonRes({ error: String(err && err.message ? err.message : err) }, 500);
    }
  },
};

async function routeRequest(request, url, path, env) {
  const method = request.method.toUpperCase();

  // --- Public Auth Endpoints ---
  if (path === "/api/login-options" && method === "GET") {
    return jsonRes([]);
  }
  if (path === "/api/login" && method === "POST") {
    return handleLogin(request, env);
  }

  // --- Background Device Sync Endpoints (called by Rust core) ---
  if (path === "/api/sysinfo" && method === "POST") {
    return handleSysinfo(request, env);
  }
  if (path === "/api/heartbeat" && method === "POST") {
    return handleHeartbeat(request, env);
  }
  if (path === "/api/peers/online" && method === "POST") {
    return handlePeersOnline(request, env);
  }
  if (path.startsWith("/api/audit") && method === "POST") {
    return jsonRes({});
  }

  // --- Authenticated Endpoints ---
  const auth = await authenticate(request, env);
  if (!auth) {
    return jsonRes({ error: "Unauthorized" }, 401);
  }

  if (path === "/api/currentUser" && (method === "POST" || method === "GET")) {
    return jsonRes(formatUserPayload(auth.user));
  }
  if (path === "/api/logout" && method === "POST") {
    await env.DB.prepare("DELETE FROM tokens WHERE token = ?")
      .bind(auth.token)
      .run();
    return emptyOk();
  }

  // --- Address Book Settings & Profiles ---
  if (path === "/api/ab/settings" && (method === "POST" || method === "GET")) {
    return jsonRes({ max_peer_one_ab: 1000 });
  }
  if (path === "/api/ab/personal" && (method === "POST" || method === "GET")) {
    return jsonRes({ guid: auth.user.ab_guid });
  }
  if (path === "/api/ab/shared/profiles" && (method === "POST" || method === "GET")) {
    return handleSharedProfiles(url, env);
  }

  // --- Address Book Peers & Tags ---
  if (path === "/api/ab/peers" && (method === "POST" || method === "GET")) {
    return handleAbPeers(url, auth.user, env);
  }

  const mTags = path.match(/^\/api\/ab\/tags\/([^/]+)$/);
  if (mTags && (method === "POST" || method === "GET")) {
    return handleAbTags(decodeURIComponent(mTags[1]), auth.user, env);
  }

  const mPeerAdd = path.match(/^\/api\/ab\/peer\/add\/([^/]+)$/);
  if (mPeerAdd && method === "POST") {
    return handleAbPeerAdd(request, decodeURIComponent(mPeerAdd[1]), auth.user, env);
  }

  const mPeerUpd = path.match(/^\/api\/ab\/peer\/update\/([^/]+)$/);
  if (mPeerUpd && method === "PUT") {
    return handleAbPeerUpdate(request, decodeURIComponent(mPeerUpd[1]), auth.user, env);
  }

  const mPeerDel = path.match(/^\/api\/ab\/peer\/([^/]+)$/);
  if (mPeerDel && method === "DELETE") {
    return handleAbPeerDelete(request, decodeURIComponent(mPeerDel[1]), auth.user, env);
  }

  const mTagAdd = path.match(/^\/api\/ab\/tag\/add\/([^/]+)$/);
  if (mTagAdd && method === "POST") {
    return handleAbTagAdd(request, decodeURIComponent(mTagAdd[1]), auth.user, env);
  }

  const mTagRename = path.match(/^\/api\/ab\/tag\/rename\/([^/]+)$/);
  if (mTagRename && method === "PUT") {
    return handleAbTagRename(request, decodeURIComponent(mTagRename[1]), auth.user, env);
  }

  const mTagUpd = path.match(/^\/api\/ab\/tag\/update\/([^/]+)$/);
  if (mTagUpd && method === "PUT") {
    return handleAbTagUpdate(request, decodeURIComponent(mTagUpd[1]), auth.user, env);
  }

  const mTagDel = path.match(/^\/api\/ab\/tag\/([^/]+)$/);
  if (mTagDel && method === "DELETE") {
    return handleAbTagDelete(request, decodeURIComponent(mTagDel[1]), auth.user, env);
  }

  // --- Device Groups / Users / Peers (Accessible Devices tab) ---
  if (path === "/api/device-group/accessible" && method === "GET") {
    return handleDeviceGroups(url, env);
  }
  if (path === "/api/users" && method === "GET") {
    return handleListUsers(url, auth.user, env);
  }
  if (path === "/api/peers" && method === "GET") {
    return handleListDevices(url, auth.user, env);
  }

  // --- Built-in Web Admin Console API ---
  if (path.startsWith("/admin/api/")) {
    return handleAdminApi(request, path, method, auth.user, env);
  }

  return jsonRes({ error: `Not found: ${method} ${path}` }, 404);
}

// ============================================================================
// Auth Handlers
// ============================================================================

async function handleLogin(request, env) {
  const body = await readJson(request);
  const username = String(body.username || "").trim();
  const password = String(body.password || "");

  if (!username || !password) {
    return jsonRes({ error: "Vui lòng nhập tên đăng nhập và mật khẩu." }, 400);
  }

  const user = await env.DB.prepare("SELECT * FROM users WHERE username = ?")
    .bind(username)
    .first();

  if (!user) {
    return jsonRes({ error: "Sai tên đăng nhập hoặc mật khẩu." }, 401);
  }
  if (user.status === 0) {
    return jsonRes({ error: "Tài khoản này đang bị khóa." }, 403);
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    return jsonRes({ error: "Sai tên đăng nhập hoặc mật khẩu." }, 401);
  }

  const token = randomHex(32);
  const now = Math.floor(Date.now() / 1000);
  const ttlDays = Math.max(
    1,
    parseInt(env.TOKEN_TTL_DAYS || String(TOKEN_DEFAULT_DAYS), 10) || TOKEN_DEFAULT_DAYS
  );
  const expiresAt = now + ttlDays * 86400;

  const deviceId = String(body.id || "").trim();
  const deviceUuid = String(body.uuid || "").trim();
  const devInfo = body.deviceInfo && typeof body.deviceInfo === "object" ? body.deviceInfo : {};
  const deviceName = String(devInfo.name || "").trim();
  const deviceOs = String(devInfo.os || "").trim();

  await env.DB.prepare(
    "INSERT INTO tokens (token, user_id, device_id, device_uuid, device_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(token, user.id, deviceId, deviceUuid, deviceName, now, expiresAt)
    .run();

  if (deviceId) {
    await upsertDevice(env, {
      device_id: deviceId,
      uuid: deviceUuid,
      device_name: deviceName,
      os: deviceOs,
      owner_username: user.username,
    });
  }

  return jsonRes({
    type: "access_token",
    access_token: token,
    user: formatUserPayload(user),
  });
}

async function authenticate(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  if (!token) return null;

  const now = Math.floor(Date.now() / 1000);
  const row = await env.DB.prepare(
    `SELECT t.token, t.expires_at, u.*
     FROM tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token = ?`
  )
    .bind(token)
    .first();

  if (!row) return null;
  if (row.expires_at < now) {
    await env.DB.prepare("DELETE FROM tokens WHERE token = ?").bind(token).run();
    return null;
  }
  if (row.status === 0) return null;

  return { token, user: row };
}

function formatUserPayload(user) {
  return {
    name: user.username,
    display_name: user.display_name || user.username,
    email: user.email || "",
    avatar: "",
    note: user.note || "",
    status: user.status,
    is_admin: Boolean(user.is_admin),
  };
}

// ============================================================================
// Address Book Handlers
// ============================================================================

async function canAccessAb(guid, user, env, writeRequired = false) {
  if (!guid) return false;
  if (guid === user.ab_guid) return true;
  const shared = await env.DB.prepare("SELECT * FROM shared_abs WHERE guid = ?")
    .bind(guid)
    .first();
  if (!shared) return false;
  if (!writeRequired) return true;
  if (user.is_admin || shared.owner_username === user.username) return true;
  return shared.default_rule >= 2;
}

async function handleSharedProfiles(url, env) {
  const { current, pageSize, offset } = parsePaging(url);
  const totalRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM shared_abs").first();
  const rows = await env.DB.prepare(
    "SELECT guid, name, owner_username, note, default_rule FROM shared_abs ORDER BY name ASC LIMIT ? OFFSET ?"
  )
    .bind(pageSize, offset)
    .all();

  const data = (rows.results || []).map((r) => ({
    guid: r.guid,
    name: r.name,
    owner: r.owner_username,
    note: r.note || "",
    rule: r.default_rule || 2,
    info: {},
  }));

  return jsonRes({
    total: totalRow ? totalRow.cnt : data.length,
    data,
    current,
    pageSize,
  });
}

async function handleAbPeers(url, user, env) {
  const guid = (url.searchParams.get("ab") || user.ab_guid || "").trim();
  if (!(await canAccessAb(guid, user, env, false))) {
    return jsonRes({ error: "Không có quyền truy cập sổ địa chỉ này." }, 403);
  }

  const { pageSize, offset } = parsePaging(url);
  const totalRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM ab_peers WHERE ab_guid = ?"
  )
    .bind(guid)
    .first();

  const rows = await env.DB.prepare(
    "SELECT * FROM ab_peers WHERE ab_guid = ? ORDER BY updated_at DESC LIMIT ? OFFSET ?"
  )
    .bind(guid, pageSize, offset)
    .all();

  const data = (rows.results || []).map((r) => {
    let tags = [];
    try {
      const parsed = JSON.parse(r.tags || "[]");
      if (Array.isArray(parsed)) tags = parsed;
    } catch (_) {}
    return {
      id: r.peer_id,
      username: r.username || "",
      hostname: r.hostname || "",
      platform: r.platform || "",
      alias: r.alias || "",
      tags,
      hash: r.hash || "",
      password: r.password || "",
      note: r.note || "",
      forceAlwaysRelay: r.force_always_relay || "false",
      rdpPort: r.rdp_port || "",
      rdpUsername: r.rdp_username || "",
    };
  });

  return jsonRes({
    total: totalRow ? totalRow.cnt : data.length,
    data,
  });
}

async function handleAbTags(guid, user, env) {
  if (!(await canAccessAb(guid, user, env, false))) {
    return jsonRes({ error: "Không có quyền truy cập sổ địa chỉ này." }, 403);
  }
  const rows = await env.DB.prepare(
    "SELECT name, color FROM ab_tags WHERE ab_guid = ? ORDER BY name ASC"
  )
    .bind(guid)
    .all();
  return jsonRes(
    (rows.results || []).map((r) => ({ name: r.name, color: Number(r.color) || 0xff006b61 }))
  );
}

async function handleAbPeerAdd(request, guid, user, env) {
  if (!(await canAccessAb(guid, user, env, true))) {
    return jsonRes({ error: "Không có quyền chỉnh sửa sổ địa chỉ này." }, 403);
  }
  const p = await readJson(request);
  const peerId = String(p.id || "").trim();
  if (!peerId) return jsonRes({ error: "Thiếu ID thiết bị." }, 400);

  const tagsJson = JSON.stringify(Array.isArray(p.tags) ? p.tags : []);
  const now = Math.floor(Date.now() / 1000);

  await env.DB.prepare(
    `INSERT INTO ab_peers (
       ab_guid, peer_id, username, hostname, platform, alias, tags,
       hash, password, note, force_always_relay, rdp_port, rdp_username, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(ab_guid, peer_id) DO UPDATE SET
       username = excluded.username,
       hostname = excluded.hostname,
       platform = excluded.platform,
       alias = CASE WHEN excluded.alias != '' THEN excluded.alias ELSE ab_peers.alias END,
       tags = excluded.tags,
       hash = CASE WHEN excluded.hash != '' THEN excluded.hash ELSE ab_peers.hash END,
       password = CASE WHEN excluded.password != '' THEN excluded.password ELSE ab_peers.password END,
       note = CASE WHEN excluded.note != '' THEN excluded.note ELSE ab_peers.note END,
       updated_at = excluded.updated_at`
  )
    .bind(
      guid,
      peerId,
      String(p.username || ""),
      String(p.hostname || ""),
      String(p.platform || ""),
      String(p.alias || ""),
      tagsJson,
      String(p.hash || ""),
      String(p.password || ""),
      String(p.note || ""),
      String(p.forceAlwaysRelay || "false"),
      String(p.rdpPort || ""),
      String(p.rdpUsername || ""),
      now
    )
    .run();

  // RustDesk _jsonDecodeActionResp requires HTTP 200 with empty body on success!
  return emptyOk();
}

async function handleAbPeerUpdate(request, guid, user, env) {
  if (!(await canAccessAb(guid, user, env, true))) {
    return jsonRes({ error: "Không có quyền chỉnh sửa sổ địa chỉ này." }, 403);
  }
  const p = await readJson(request);
  const peerId = String(p.id || "").trim();
  if (!peerId) return jsonRes({ error: "Thiếu ID thiết bị." }, 400);

  const sets = [];
  const vals = [];
  const addField = (col, val) => {
    sets.push(`${col} = ?`);
    vals.push(val);
  };

  if (p.username !== undefined) addField("username", String(p.username));
  if (p.hostname !== undefined) addField("hostname", String(p.hostname));
  if (p.platform !== undefined) addField("platform", String(p.platform));
  if (p.alias !== undefined) addField("alias", String(p.alias));
  if (p.tags !== undefined) addField("tags", JSON.stringify(Array.isArray(p.tags) ? p.tags : []));
  if (p.hash !== undefined) addField("hash", String(p.hash));
  if (p.password !== undefined) addField("password", String(p.password));
  if (p.note !== undefined) addField("note", String(p.note));
  if (p.forceAlwaysRelay !== undefined) addField("force_always_relay", String(p.forceAlwaysRelay));
  if (p.rdpPort !== undefined) addField("rdp_port", String(p.rdpPort));
  if (p.rdpUsername !== undefined) addField("rdp_username", String(p.rdpUsername));

  if (sets.length > 0) {
    addField("updated_at", Math.floor(Date.now() / 1000));
    vals.push(guid, peerId);
    await env.DB.prepare(
      `UPDATE ab_peers SET ${sets.join(", ")} WHERE ab_guid = ? AND peer_id = ?`
    )
      .bind(...vals)
      .run();
  }

  return emptyOk();
}

async function handleAbPeerDelete(request, guid, user, env) {
  if (!(await canAccessAb(guid, user, env, true))) {
    return jsonRes({ error: "Không có quyền xóa trong sổ địa chỉ này." }, 403);
  }
  const ids = await readJson(request);
  if (Array.isArray(ids)) {
    for (const rawId of ids) {
      const id = String(rawId || "").trim();
      if (id) {
        await env.DB.prepare("DELETE FROM ab_peers WHERE ab_guid = ? AND peer_id = ?")
          .bind(guid, id)
          .run();
      }
    }
  }
  return emptyOk();
}

async function handleAbTagAdd(request, guid, user, env) {
  if (!(await canAccessAb(guid, user, env, true))) {
    return jsonRes({ error: "Không có quyền thêm thẻ." }, 403);
  }
  const body = await readJson(request);
  const name = String(body.name || "").trim();
  if (!name) return jsonRes({ error: "Tên thẻ không được để trống." }, 400);
  const color = Number(body.color) || 0xff006b61;

  await env.DB.prepare(
    `INSERT INTO ab_tags (ab_guid, name, color) VALUES (?, ?, ?)
     ON CONFLICT(ab_guid, name) DO UPDATE SET color = excluded.color`
  )
    .bind(guid, name, color)
    .run();

  return emptyOk();
}

async function handleAbTagRename(request, guid, user, env) {
  if (!(await canAccessAb(guid, user, env, true))) {
    return jsonRes({ error: "Không có quyền đổi tên thẻ." }, 403);
  }
  const body = await readJson(request);
  const oldName = String(body.old || "").trim();
  const newName = String(body.new || "").trim();
  if (!oldName || !newName) return jsonRes({ error: "Thiếu tên thẻ." }, 400);

  await env.DB.prepare("UPDATE ab_tags SET name = ? WHERE ab_guid = ? AND name = ?")
    .bind(newName, guid, oldName)
    .run();

  const peers = await env.DB.prepare(
    "SELECT peer_id, tags FROM ab_peers WHERE ab_guid = ?"
  )
    .bind(guid)
    .all();

  for (const r of peers.results || []) {
    try {
      const tags = JSON.parse(r.tags || "[]");
      if (Array.isArray(tags) && tags.includes(oldName)) {
        const updated = [...new Set(tags.map((t) => (t === oldName ? newName : t)))];
        await env.DB.prepare(
          "UPDATE ab_peers SET tags = ? WHERE ab_guid = ? AND peer_id = ?"
        )
          .bind(JSON.stringify(updated), guid, r.peer_id)
          .run();
      }
    } catch (_) {}
  }

  return emptyOk();
}

async function handleAbTagUpdate(request, guid, user, env) {
  if (!(await canAccessAb(guid, user, env, true))) {
    return jsonRes({ error: "Không có quyền sửa màu thẻ." }, 403);
  }
  const body = await readJson(request);
  const name = String(body.name || "").trim();
  const color = Number(body.color) || 0xff006b61;
  if (!name) return jsonRes({ error: "Thiếu tên thẻ." }, 400);

  await env.DB.prepare(
    "UPDATE ab_tags SET color = ? WHERE ab_guid = ? AND name = ?"
  )
    .bind(color, guid, name)
    .run();

  return emptyOk();
}

async function handleAbTagDelete(request, guid, user, env) {
  if (!(await canAccessAb(guid, user, env, true))) {
    return jsonRes({ error: "Không có quyền xóa thẻ." }, 403);
  }
  const tagList = await readJson(request);
  if (!Array.isArray(tagList) || tagList.length === 0) return emptyOk();

  const toDelete = new Set(tagList.map((t) => String(t)));
  for (const name of toDelete) {
    await env.DB.prepare("DELETE FROM ab_tags WHERE ab_guid = ? AND name = ?")
      .bind(guid, name)
      .run();
  }

  const peers = await env.DB.prepare(
    "SELECT peer_id, tags FROM ab_peers WHERE ab_guid = ?"
  )
    .bind(guid)
    .all();

  for (const r of peers.results || []) {
    try {
      const tags = JSON.parse(r.tags || "[]");
      if (Array.isArray(tags) && tags.some((t) => toDelete.has(String(t)))) {
        const filtered = tags.filter((t) => !toDelete.has(String(t)));
        await env.DB.prepare(
          "UPDATE ab_peers SET tags = ? WHERE ab_guid = ? AND peer_id = ?"
        )
          .bind(JSON.stringify(filtered), guid, r.peer_id)
          .run();
      }
    } catch (_) {}
  }

  return emptyOk();
}

// ============================================================================
// Devices / Groups / Users / Sysinfo
// ============================================================================

async function handleDeviceGroups(url, env) {
  const rows = await env.DB.prepare(
    "SELECT DISTINCT device_group_name AS name FROM devices WHERE device_group_name != '' ORDER BY name ASC"
  ).all();
  const data = (rows.results || []).map((r) => ({ name: r.name }));
  return jsonRes({ total: data.length, data });
}

async function handleListUsers(url, currentUser, env) {
  const { pageSize, offset } = parsePaging(url);
  if (currentUser.is_admin) {
    const totalRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM users WHERE status = 1"
    ).first();
    const rows = await env.DB.prepare(
      "SELECT * FROM users WHERE status = 1 ORDER BY username ASC LIMIT ? OFFSET ?"
    )
      .bind(pageSize, offset)
      .all();
    return jsonRes({
      total: totalRow ? totalRow.cnt : 0,
      data: (rows.results || []).map(formatUserPayload),
    });
  }
  return jsonRes({ total: 1, data: [formatUserPayload(currentUser)] });
}

async function handleListDevices(url, currentUser, env) {
  const { pageSize, offset } = parsePaging(url);
  let totalRow;
  let rows;
  if (currentUser.is_admin) {
    totalRow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM devices").first();
    rows = await env.DB.prepare(
      "SELECT * FROM devices ORDER BY last_seen_at DESC LIMIT ? OFFSET ?"
    )
      .bind(pageSize, offset)
      .all();
  } else {
    totalRow = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM devices WHERE owner_username = ?"
    )
      .bind(currentUser.username)
      .first();
    rows = await env.DB.prepare(
      "SELECT * FROM devices WHERE owner_username = ? ORDER BY last_seen_at DESC LIMIT ? OFFSET ?"
    )
      .bind(currentUser.username, pageSize, offset)
      .all();
  }

  const data = (rows.results || []).map((d) => ({
    id: d.device_id,
    status: 1,
    user: d.owner_username || "",
    user_name: d.owner_username || "",
    device_group_name: d.device_group_name || "PQT Desk",
    note: d.note || "",
    info: {
      username: d.username || "",
      device_name: d.device_name || "",
      os: d.os || "",
      version: d.version || "",
    },
  }));

  return jsonRes({ total: totalRow ? totalRow.cnt : data.length, data });
}

async function handleSysinfo(request, env) {
  const body = await readJson(request);
  const deviceId = String(body.id || "").trim();
  if (deviceId) {
    await upsertDevice(env, {
      device_id: deviceId,
      uuid: String(body.uuid || ""),
      username: String(body.username || ""),
      device_name: String(body.hostname || body.device_name || ""),
      os: String(body.os || ""),
      version: String(body.version || ""),
    });
  }
  return jsonRes({ msg: "ok" });
}

async function handleHeartbeat(request, env) {
  const body = await readJson(request);
  const deviceId = String(body.id || "").trim();
  const uuid = String(body.uuid || "").trim();
  const now = Math.floor(Date.now() / 1000);
  if (deviceId) {
    await env.DB.prepare(
      `INSERT INTO devices (device_id, uuid, device_group_name, last_seen_at)
       VALUES (?, ?, 'PQT Desk', ?)
       ON CONFLICT(device_id) DO UPDATE SET
         uuid = CASE WHEN excluded.uuid != '' THEN excluded.uuid ELSE devices.uuid END,
         last_seen_at = excluded.last_seen_at`
    )
      .bind(deviceId, uuid, now)
      .run();
  }
  return jsonRes({ modified_at: now });
}

async function handlePeersOnline(request, env) {
  const body = await readJson(request);
  const rawIds = Array.isArray(body.ids) ? body.ids : [];
  const ids = rawIds
    .map((v) => String(v || "").trim())
    .filter((v) => v.length > 0 && v.length <= 64)
    .slice(0, 500);
  if (!ids.length) {
    return jsonRes({ onlines: [], offlines: [] });
  }
  const now = Math.floor(Date.now() / 1000);
  const threshold = now - 60;
  const onlineSet = new Set();
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = await env.DB.prepare(
      `SELECT device_id FROM devices WHERE device_id IN (${placeholders}) AND last_seen_at >= ?`
    )
      .bind(...chunk, threshold)
      .all();
    for (const r of rows.results || []) {
      onlineSet.add(String(r.device_id));
    }
  }
  const onlines = [];
  const offlines = [];
  for (const id of ids) {
    if (onlineSet.has(id)) onlines.push(id);
    else offlines.push(id);
  }
  return jsonRes({ onlines, offlines });
}

async function upsertDevice(env, info) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO devices (
       device_id, uuid, username, device_name, os, version, owner_username, device_group_name, last_seen_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PQT Desk', ?)
     ON CONFLICT(device_id) DO UPDATE SET
       uuid = CASE WHEN excluded.uuid != '' THEN excluded.uuid ELSE devices.uuid END,
       username = CASE WHEN excluded.username != '' THEN excluded.username ELSE devices.username END,
       device_name = CASE WHEN excluded.device_name != '' THEN excluded.device_name ELSE devices.device_name END,
       os = CASE WHEN excluded.os != '' THEN excluded.os ELSE devices.os END,
       version = CASE WHEN excluded.version != '' THEN excluded.version ELSE devices.version END,
       owner_username = CASE WHEN excluded.owner_username != '' THEN excluded.owner_username ELSE devices.owner_username END,
       last_seen_at = excluded.last_seen_at`
  )
    .bind(
      info.device_id,
      info.uuid || "",
      info.username || "",
      info.device_name || "",
      info.os || "",
      info.version || "",
      info.owner_username || "",
      now
    )
    .run();
}

// ============================================================================
// Built-in Web Admin Console API
// ============================================================================

async function handleAdminApi(request, path, method, user, env) {
  if (!user.is_admin) {
    return jsonRes({ error: "Chỉ quản trị viên mới có quyền thao tác mục này." }, 403);
  }

  if (path === "/admin/api/overview" && method === "GET") {
    const [usersRes, sharedRes, devicesRes] = await Promise.all([
      env.DB.prepare(
        "SELECT id, username, display_name, email, is_admin, status, ab_guid, note, created_at FROM users ORDER BY id ASC"
      ).all(),
      env.DB.prepare("SELECT * FROM shared_abs ORDER BY created_at DESC").all(),
      env.DB.prepare("SELECT * FROM devices ORDER BY last_seen_at DESC LIMIT 200").all(),
    ]);
    return jsonRes({
      me: formatUserPayload(user),
      users: usersRes.results || [],
      shared_abs: sharedRes.results || [],
      devices: devicesRes.results || [],
    });
  }

  if (path === "/admin/api/users" && method === "POST") {
    const body = await readJson(request);
    const username = String(body.username || "").trim();
    const password = String(body.password || "");
    const displayName = String(body.display_name || username).trim();
    const isAdmin = body.is_admin ? 1 : 0;

    if (!/^[a-zA-Z0-9._-]{2,40}$/.test(username)) {
      return jsonRes({ error: "Tên tài khoản chỉ gồm chữ, số, dấu . _ - (2–40 ký tự)." }, 400);
    }
    if (password.length < 6) {
      return jsonRes({ error: "Mật khẩu cần tối thiểu 6 ký tự." }, 400);
    }

    const exists = await env.DB.prepare("SELECT id FROM users WHERE username = ?")
      .bind(username)
      .first();
    if (exists) {
      return jsonRes({ error: `Tài khoản '${username}' đã tồn tại.` }, 409);
    }

    const passwordHash = await hashPassword(password);
    const abGuid = `ab_${randomHex(12)}`;
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(
      "INSERT INTO users (username, display_name, email, password_hash, is_admin, status, ab_guid, created_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)"
    )
      .bind(username, displayName, String(body.email || ""), passwordHash, isAdmin, abGuid, now)
      .run();

    return jsonRes({ ok: true, username });
  }

  const mUser = path.match(/^\/admin\/api\/users\/([^/]+)$/);
  if (mUser) {
    const target = decodeURIComponent(mUser[1]);
    if (method === "PUT") {
      const body = await readJson(request);
      if (body.password && String(body.password).length >= 6) {
        const hash = await hashPassword(String(body.password));
        await env.DB.prepare("UPDATE users SET password_hash = ? WHERE username = ?")
          .bind(hash, target)
          .run();
      }
      if (body.display_name !== undefined) {
        await env.DB.prepare("UPDATE users SET display_name = ? WHERE username = ?")
          .bind(String(body.display_name), target)
          .run();
      }
      if (body.status !== undefined && target !== user.username) {
        await env.DB.prepare("UPDATE users SET status = ? WHERE username = ?")
          .bind(body.status ? 1 : 0, target)
          .run();
      }
      return jsonRes({ ok: true });
    }
    if (method === "DELETE") {
      if (target === user.username) {
        return jsonRes({ error: "Không thể tự xóa tài khoản đang đăng nhập." }, 400);
      }
      const row = await env.DB.prepare("SELECT id, ab_guid FROM users WHERE username = ?")
        .bind(target)
        .first();
      if (row) {
        await env.DB.prepare("DELETE FROM tokens WHERE user_id = ?").bind(row.id).run();
        await env.DB.prepare("DELETE FROM ab_peers WHERE ab_guid = ?").bind(row.ab_guid).run();
        await env.DB.prepare("DELETE FROM ab_tags WHERE ab_guid = ?").bind(row.ab_guid).run();
        await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(row.id).run();
      }
      return jsonRes({ ok: true });
    }
  }

  if (path === "/admin/api/shared-abs" && method === "POST") {
    const body = await readJson(request);
    const name = String(body.name || "").trim();
    const rule = [1, 2, 3].includes(Number(body.rule)) ? Number(body.rule) : 2;
    if (!name) return jsonRes({ error: "Tên sổ địa chỉ chung không được để trống." }, 400);

    const guid = `sab_${randomHex(12)}`;
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT INTO shared_abs (guid, name, owner_username, note, default_rule, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    )
      .bind(guid, name, user.username, String(body.note || ""), rule, now)
      .run();
    return jsonRes({ ok: true, guid, name });
  }

  const mSab = path.match(/^\/admin\/api\/shared-abs\/([^/]+)$/);
  if (mSab && method === "DELETE") {
    const guid = decodeURIComponent(mSab[1]);
    await env.DB.prepare("DELETE FROM ab_peers WHERE ab_guid = ?").bind(guid).run();
    await env.DB.prepare("DELETE FROM ab_tags WHERE ab_guid = ?").bind(guid).run();
    await env.DB.prepare("DELETE FROM shared_abs WHERE guid = ?").bind(guid).run();
    return jsonRes({ ok: true });
  }

  return jsonRes({ error: "Admin endpoint not found" }, 404);
}

// ============================================================================
// Schema Bootstrap & Crypto Helpers
// ============================================================================

async function ensureSchemaAndAdmin(env) {
  if (_schemaReady) return;

  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      is_admin INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 1,
      ab_guid TEXT NOT NULL UNIQUE,
      note TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS tokens (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      device_id TEXT NOT NULL DEFAULT '',
      device_uuid TEXT NOT NULL DEFAULT '',
      device_name TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS shared_abs (
      guid TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      owner_username TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      default_rule INTEGER NOT NULL DEFAULT 2,
      created_at INTEGER NOT NULL
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS ab_peers (
      ab_guid TEXT NOT NULL,
      peer_id TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      hostname TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      alias TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      hash TEXT NOT NULL DEFAULT '',
      password TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      force_always_relay TEXT NOT NULL DEFAULT 'false',
      rdp_port TEXT NOT NULL DEFAULT '',
      rdp_username TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (ab_guid, peer_id)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS ab_tags (
      ab_guid TEXT NOT NULL,
      name TEXT NOT NULL,
      color INTEGER NOT NULL DEFAULT 4278217569,
      PRIMARY KEY (ab_guid, name)
    )`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS devices (
      device_id TEXT PRIMARY KEY,
      uuid TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '',
      device_name TEXT NOT NULL DEFAULT '',
      os TEXT NOT NULL DEFAULT '',
      version TEXT NOT NULL DEFAULT '',
      owner_username TEXT NOT NULL DEFAULT '',
      device_group_name TEXT NOT NULL DEFAULT 'PQT Desk',
      note TEXT NOT NULL DEFAULT '',
      last_seen_at INTEGER NOT NULL
    )`),
  ]);

  const count = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM users").first();
  if (!count || count.cnt === 0) {
    const adminUser = (env.ADMIN_USERNAME || "admin").trim();
    const adminPass = (env.ADMIN_PASSWORD || "PqtDesk@2026").trim();
    const hash = await hashPassword(adminPass);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO users (username, display_name, email, password_hash, is_admin, status, ab_guid, created_at) VALUES (?, 'Quản trị PQT Desk', '', ?, 1, 1, ?, ?)"
    )
      .bind(adminUser, hash, `ab_${randomHex(12)}`, now)
      .run();
  }

  _schemaReady = true;
}

async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const derived = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toHex(salt)}$${toHex(derived)}`;
}

async function verifyPassword(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = parseInt(parts[1], 10);
  const salt = fromHex(parts[2]);
  const expected = parts[3];
  const derived = toHex(await pbkdf2(password, salt, iterations));
  return timingSafeEqual(derived, expected);
}

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    key,
    256
  );
  return new Uint8Array(bits);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function randomHex(byteLen) {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function parsePaging(url) {
  const current = Math.max(1, parseInt(url.searchParams.get("current") || "1", 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(url.searchParams.get("pageSize") || "100", 10) || 100));
  return { current, pageSize, offset: (current - 1) * pageSize };
}

async function readJson(request) {
  try {
    const text = await request.text();
    return text ? JSON.parse(text) : {};
  } catch (_) {
    return {};
  }
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders() },
  });
}

function emptyOk() {
  return new Response("", { status: 200, headers: corsHeaders() });
}

// ============================================================================
// Built-in PQT Desk Web Admin Console (HTML)
// ============================================================================

function renderAdminHtml() {
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PQT Desk — Quản trị Tài khoản & Sổ địa chỉ</title>
<style>
  :root { --teal:#006B61; --teal2:#00897B; --gold:#F5B400; --bg:#0f171a; --card:#162227; --text:#eaf4f3; --muted:#95b3af; }
  * { box-sizing:border-box; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }
  body { margin:0; background:var(--bg); color:var(--text); }
  header { background:var(--teal); padding:14px 24px; display:flex; justify-content:space-between; align-items:center; border-bottom:2px solid var(--gold); }
  header h1 { margin:0; font-size:18px; }
  main { max-width:980px; margin:24px auto; padding:0 16px; }
  .card { background:var(--card); border:1px solid #243840; border-radius:12px; padding:18px; margin-bottom:18px; }
  h2 { margin:0 0 12px; font-size:16px; color:var(--gold); }
  input, select { background:#0c1316; color:var(--text); border:1px solid #2b454e; border-radius:8px; padding:8px 10px; margin-right:8px; margin-bottom:8px; }
  button { background:var(--teal); color:#fff; border:none; border-radius:8px; padding:8px 14px; cursor:pointer; font-weight:600; }
  button:hover { background:var(--teal2); }
  button.danger { background:#9e2a2b; }
  button.gold { background:var(--gold); color:#003E3A; }
  table { width:100%; border-collapse:collapse; font-size:13.5px; }
  th, td { text-align:left; padding:8px; border-bottom:1px solid #243840; }
  .muted { color:var(--muted); font-size:12.5px; }
  .hidden { display:none; }
  .err { color:#ff7b7b; font-size:13px; margin-top:6px; }
</style>
</head>
<body>
<header>
  <h1>PQT Desk API Console</h1>
  <div id="userBar" class="hidden">
    <span id="meName" style="margin-right:12px;"></span>
    <button class="gold" onclick="logout()">Đăng xuất</button>
  </div>
</header>
<main>
  <div id="loginBox" class="card" style="max-width:420px;margin:40px auto;">
    <h2>Đăng nhập Quản trị</h2>
    <p class="muted">Mặc định lần đầu: <b>admin</b> / <b>PqtDesk@2026</b> (hãy đổi mật khẩu ngay sau khi vào).</p>
    <div><input id="lUser" placeholder="Tên đăng nhập" value="admin" style="width:100%"></div>
    <div><input id="lPass" type="password" placeholder="Mật khẩu" style="width:100%"></div>
    <button onclick="login()" style="width:100%">Đăng nhập</button>
    <div id="lErr" class="err"></div>
  </div>

  <div id="appBox" class="hidden">
    <div class="card">
      <h2>Quản lý Tài khoản (Đồng bộ Sổ địa chỉ)</h2>
      <div>
        <input id="uName" placeholder="Tên đăng nhập (vd: tienpq)">
        <input id="uDisp" placeholder="Tên hiển thị">
        <input id="uPass" type="password" placeholder="Mật khẩu (>=6 ký tự)">
        <label style="margin-right:10px;font-size:13px;"><input id="uAdmin" type="checkbox"> Quản trị</label>
        <button onclick="createUser()">+ Tạo tài khoản</button>
      </div>
      <div id="uErr" class="err"></div>
      <table style="margin-top:10px;">
        <thead><tr><th>Tài khoản</th><th>Tên hiển thị</th><th>Vai trò</th><th>Thao tác</th></tr></thead>
        <tbody id="uBody"></tbody>
      </table>
    </div>

    <div class="card">
      <h2>Sổ địa chỉ dùng chung (Shared Address Books)</h2>
      <div>
        <input id="sName" placeholder="Tên sổ chung (vd: Máy Phòng Kỹ Thuật)">
        <select id="sRule"><option value="2">Đọc / Ghi (RW)</option><option value="1">Chỉ xem (R)</option><option value="3">Toàn quyền (F)</option></select>
        <button onclick="createSharedAb()">+ Tạo sổ chung</button>
      </div>
      <table style="margin-top:10px;">
        <thead><tr><th>Tên sổ chung</th><th>Người tạo</th><th>Quyền mặc định</th><th>Thao tác</th></tr></thead>
        <tbody id="sBody"></tbody>
      </table>
    </div>

    <div class="card">
      <h2>Thiết bị đã kết nối API</h2>
      <table>
        <thead><tr><th>ID</th><th>Tên máy</th><th>Hệ điều hành</th><th>Tài khoản</th></tr></thead>
        <tbody id="dBody"></tbody>
      </table>
    </div>
  </div>
</main>
<script>
const LS_KEY = 'pqt_api_token';
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const api = async (path, method='GET', body=null) => {
  const token = localStorage.getItem(LS_KEY) || '';
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (token) opts.headers['Authorization'] = 'Bearer ' + token;
  if (body !== null) opts.body = JSON.stringify(body);
  const r = await fetch(path, opts);
  const txt = await r.text();
  let data = {};
  try { data = txt ? JSON.parse(txt) : {}; } catch {}
  if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
  return data;
};
async function login() {
  document.getElementById('lErr').textContent = '';
  try {
    const res = await api('/api/login', 'POST', {
      username: document.getElementById('lUser').value.trim(),
      password: document.getElementById('lPass').value,
    });
    localStorage.setItem(LS_KEY, res.access_token);
    await loadAll();
  } catch (e) { document.getElementById('lErr').textContent = e.message; }
}
async function logout() {
  try { await api('/api/logout', 'POST', {}); } catch {}
  localStorage.removeItem(LS_KEY);
  location.reload();
}
async function loadAll() {
  try {
    const d = await api('/admin/api/overview');
    document.getElementById('loginBox').classList.add('hidden');
    document.getElementById('appBox').classList.remove('hidden');
    document.getElementById('userBar').classList.remove('hidden');
    document.getElementById('meName').textContent = d.me.display_name + ' (' + d.me.name + ')';

    document.getElementById('uBody').innerHTML = d.users.map(u => \`<tr>
      <td><b>\${esc(u.username)}</b></td>
      <td>\${esc(u.display_name)}</td>
      <td>\${u.is_admin ? 'Quản trị' : 'Người dùng'}</td>
      <td>
        <button data-u="\${esc(u.username)}" onclick="resetPass(this.dataset.u)">Đổi mật khẩu</button>
        \${u.username !== d.me.name ? '<button class="danger" data-u="'+esc(u.username)+'" onclick="delUser(this.dataset.u)">Xóa</button>' : ''}
      </td></tr>\`).join('');

    const ruleLabel = r => r === 1 ? 'Chỉ xem' : (r === 3 ? 'Toàn quyền' : 'Đọc / Ghi');
    document.getElementById('sBody').innerHTML = d.shared_abs.map(s => \`<tr>
      <td><b>\${esc(s.name)}</b></td><td>\${esc(s.owner_username)}</td><td>\${ruleLabel(s.default_rule)}</td>
      <td><button class="danger" data-g="\${esc(s.guid)}" onclick="delSab(this.dataset.g)">Xóa</button></td></tr>\`).join('') || '<tr><td colspan="4" class="muted">Chưa có sổ dùng chung nào.</td></tr>';

    document.getElementById('dBody').innerHTML = d.devices.map(x => \`<tr>
      <td><b>\${esc(x.device_id)}</b></td><td>\${esc(x.device_name || '-')}</td><td>\${esc(x.os || '-')}</td><td>\${esc(x.owner_username || '-')}</td></tr>\`).join('') || '<tr><td colspan="4" class="muted">Chưa có thiết bị nào đăng nhập.</td></tr>';
  } catch (e) {
    localStorage.removeItem(LS_KEY);
    document.getElementById('loginBox').classList.remove('hidden');
    document.getElementById('appBox').classList.add('hidden');
  }
}
async function createUser() {
  document.getElementById('uErr').textContent = '';
  try {
    await api('/admin/api/users', 'POST', {
      username: document.getElementById('uName').value.trim(),
      display_name: document.getElementById('uDisp').value.trim(),
      password: document.getElementById('uPass').value,
      is_admin: document.getElementById('uAdmin').checked,
    });
    document.getElementById('uName').value = '';
    document.getElementById('uDisp').value = '';
    document.getElementById('uPass').value = '';
    await loadAll();
  } catch (e) { document.getElementById('uErr').textContent = e.message; }
}
async function resetPass(u) {
  const pw = prompt('Nhập mật khẩu mới cho ' + u + ' (>= 6 ký tự):');
  if (!pw) return;
  try { await api('/admin/api/users/' + encodeURIComponent(u), 'PUT', { password: pw }); alert('Đã đổi mật khẩu thành công!'); } catch (e) { alert(e.message); }
}
async function delUser(u) {
  if (!confirm('Xóa tài khoản ' + u + ' cùng toàn bộ sổ địa chỉ cá nhân?')) return;
  try { await api('/admin/api/users/' + encodeURIComponent(u), 'DELETE'); await loadAll(); } catch (e) { alert(e.message); }
}
async function createSharedAb() {
  const name = document.getElementById('sName').value.trim();
  const rule = Number(document.getElementById('sRule').value);
  if (!name) return;
  try { await api('/admin/api/shared-abs', 'POST', { name, rule }); document.getElementById('sName').value = ''; await loadAll(); } catch (e) { alert(e.message); }
}
async function delSab(g) {
  if (!confirm('Xóa sổ địa chỉ dùng chung này?')) return;
  try { await api('/admin/api/shared-abs/' + encodeURIComponent(g), 'DELETE'); await loadAll(); } catch (e) { alert(e.message); }
}
if (localStorage.getItem(LS_KEY)) loadAll();
</script>
</body>
</html>`;
}
