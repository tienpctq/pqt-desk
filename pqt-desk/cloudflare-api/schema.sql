-- PQT Desk RustDesk-Compatible API Server (Cloudflare D1 / SQLite)
-- Note: api-worker.js also auto-creates these tables on first request.

CREATE TABLE IF NOT EXISTS users (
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
);

CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  device_uuid TEXT NOT NULL DEFAULT '',
  device_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tokens_user_id ON tokens(user_id);

CREATE TABLE IF NOT EXISTS shared_abs (
  guid TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  owner_username TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  default_rule INTEGER NOT NULL DEFAULT 2,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ab_peers (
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
);

CREATE TABLE IF NOT EXISTS ab_tags (
  ab_guid TEXT NOT NULL,
  name TEXT NOT NULL,
  color INTEGER NOT NULL DEFAULT 4278217569,
  PRIMARY KEY (ab_guid, name)
);

CREATE TABLE IF NOT EXISTS devices (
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
);
