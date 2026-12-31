-- burakai-rebuilded Cloudflare D1 Schema
-- Run this in Cloudflare Dashboard > D1 > Console (the server also auto-creates & migrates these tables on startup).

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  coins REAL NOT NULL DEFAULT 15,
  last_star_at INTEGER,
  star_streak INTEGER NOT NULL DEFAULT 0,
  signup_ip TEXT,
  signup_bonus_granted INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER,
  last_ip TEXT,
  is_banned INTEGER NOT NULL DEFAULT 0,
  ban_until INTEGER,
  ban_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
CREATE INDEX IF NOT EXISTS idx_users_last_ip ON users(last_ip);
CREATE INDEX IF NOT EXISTS idx_users_signup_ip ON users(signup_ip, created_at DESC);

CREATE TABLE IF NOT EXISTS star_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  rarity TEXT NOT NULL,
  name TEXT NOT NULL,
  coins REAL NOT NULL,
  streak_bonus REAL NOT NULL DEFAULT 0,
  opened_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_star_history_user_time ON star_history(user_id, opened_at DESC);

CREATE TABLE IF NOT EXISTS ip_bans (
  ip TEXT PRIMARY KEY,
  username TEXT,
  ban_until INTEGER,
  ban_reason TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  model_id TEXT,
  provider TEXT,
  ip TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_user_id ON messages(user_id);
CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  username TEXT NOT NULL,
  ip TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);

CREATE TABLE IF NOT EXISTS provider_daily_usage (
  provider TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider, day_utc)
);

