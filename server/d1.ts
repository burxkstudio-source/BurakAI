export interface DbUser {
  id: string;
  username: string;
  password_hash: string;
  role: 'admin' | 'user';
  created_at: number;
  last_login_at: number | null;
  last_ip: string | null;
  is_banned: number;
  ban_until: number | null; // null = permanent when is_banned === 1
  ban_reason: string | null;
}

export interface DbIpBan {
  ip: string;
  username: string | null;
  ban_until: number | null; // null = permanent
  ban_reason: string | null;
  created_at: number;
  created_by: string | null;
}

export interface DbMessage {
  id: string;
  user_id: string;
  username: string;
  role: 'user' | 'assistant';
  content: string;
  model_id: string | null;
  provider: string | null;
  ip: string | null;
  created_at: number;
}

export interface DbSession {
  token_hash: string;
  user_id: string;
  username: string;
  ip: string | null;
  expires_at: number;
  created_at: number;
}

interface D1QueryResponse<T = Record<string, unknown>> {
  success: boolean;
  errors?: Array<{message: string}>;
  result?: Array<{
    results?: T[];
    success?: boolean;
  }>;
}

export function isD1Configured(): boolean {
  return Boolean(
    process.env.CLOUDFLARE_ACCOUNT_ID?.trim() &&
      process.env.CLOUDFLARE_D1_DATABASE_ID?.trim() &&
      process.env.CLOUDFLARE_API_TOKEN?.trim()
  );
}

export function getStorageMode(): 'd1' | 'memory' {
  return isD1Configured() ? 'd1' : 'memory';
}

// Server-side in-memory fallback store used strictly when D1 Secrets are not yet configured.
const memUsers = new Map<string, DbUser>(); // keyed by lowercase username
const memIpBans = new Map<string, DbIpBan>();
const memMessages: DbMessage[] = [];
const memSessions = new Map<string, DbSession>();

let schemaInitialized = false;
let schemaPromise: Promise<void> | null = null;

async function d1Query<T = Record<string, unknown>>(
  sql: string,
  params: Array<string | number | null> = []
): Promise<T[]> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID!.trim();
  const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID!.trim();
  const apiToken = process.env.CLOUDFLARE_API_TOKEN!.trim();

  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({sql, params}),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Cloudflare D1 HTTP ${res.status}: ${text.slice(0, 180)}`);
  }

  const data = (await res.json()) as D1QueryResponse<T>;
  if (!data.success) {
    const msg = data.errors?.map((e) => e.message).join('; ') || 'Bilinmeyen D1 hatası';
    throw new Error(`Cloudflare D1 error: ${msg}`);
  }

  return data.result?.[0]?.results ?? [];
}

export async function ensureD1Schema(): Promise<void> {
  if (!isD1Configured() || schemaInitialized) return;
  if (schemaPromise) return schemaPromise;

  schemaPromise = (async () => {
    try {
      const existing = await d1Query<{name: string}>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','ip_bans','messages','sessions')"
      );
      if (existing.length >= 4) {
        schemaInitialized = true;
        return;
      }

      const existingSet = new Set(existing.map((r) => r.name));
      const statements: Array<[string, string]> = [
        [
          'users',
          `CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user',
            created_at INTEGER NOT NULL,
            last_login_at INTEGER,
            last_ip TEXT,
            is_banned INTEGER NOT NULL DEFAULT 0,
            ban_until INTEGER,
            ban_reason TEXT
          )`,
        ],
        [
          'ip_bans',
          `CREATE TABLE IF NOT EXISTS ip_bans (
            ip TEXT PRIMARY KEY,
            username TEXT,
            ban_until INTEGER,
            ban_reason TEXT,
            created_at INTEGER NOT NULL,
            created_by TEXT
          )`,
        ],
        [
          'messages',
          `CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            username TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            model_id TEXT,
            provider TEXT,
            ip TEXT,
            created_at INTEGER NOT NULL
          )`,
        ],
        [
          'sessions',
          `CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            username TEXT NOT NULL,
            ip TEXT,
            expires_at INTEGER NOT NULL,
            created_at INTEGER NOT NULL
          )`,
        ],
      ];

      for (const [name, sql] of statements) {
        if (!existingSet.has(name)) {
          await d1Query(sql);
        }
      }
      schemaInitialized = true;
    } finally {
      schemaPromise = null;
    }
  })();

  return schemaPromise;
}

export async function countUsers(): Promise<number> {
  if (!isD1Configured()) return memUsers.size;
  await ensureD1Schema();
  const rows = await d1Query<{cnt: number}>('SELECT COUNT(*) as cnt FROM users');
  return Number(rows[0]?.cnt ?? 0);
}

export async function countAdmins(): Promise<number> {
  if (!isD1Configured()) {
    let n = 0;
    for (const u of memUsers.values()) {
      if (u.role === 'admin') n++;
    }
    return n;
  }
  await ensureD1Schema();
  const rows = await d1Query<{cnt: number}>("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'");
  return Number(rows[0]?.cnt ?? 0);
}

export async function findUserByUsername(username: string): Promise<DbUser | null> {
  const key = username.trim().toLowerCase();
  if (!isD1Configured()) {
    return memUsers.get(key) ?? null;
  }
  await ensureD1Schema();
  const rows = await d1Query<DbUser>('SELECT * FROM users WHERE username = ? LIMIT 1', [key]);
  return rows[0] ?? null;
}

export async function findUserById(id: string): Promise<DbUser | null> {
  if (!isD1Configured()) {
    for (const u of memUsers.values()) {
      if (u.id === id) return u;
    }
    return null;
  }
  await ensureD1Schema();
  const rows = await d1Query<DbUser>('SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
  return rows[0] ?? null;
}

export async function createUser(user: DbUser): Promise<void> {
  const normalized: DbUser = {...user, username: user.username.trim().toLowerCase()};
  if (!isD1Configured()) {
    memUsers.set(normalized.username, normalized);
    return;
  }
  await ensureD1Schema();
  await d1Query(
    `INSERT INTO users (id, username, password_hash, role, created_at, last_login_at, last_ip, is_banned, ban_until, ban_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      normalized.id,
      normalized.username,
      normalized.password_hash,
      normalized.role,
      normalized.created_at,
      normalized.last_login_at,
      normalized.last_ip,
      normalized.is_banned,
      normalized.ban_until,
      normalized.ban_reason,
    ]
  );
}

export async function updateUserLogin(userId: string, ip: string): Promise<void> {
  const now = Date.now();
  if (!isD1Configured()) {
    for (const u of memUsers.values()) {
      if (u.id === userId) {
        u.last_login_at = now;
        u.last_ip = ip;
      }
    }
    return;
  }
  await ensureD1Schema();
  await d1Query('UPDATE users SET last_login_at = ?, last_ip = ? WHERE id = ?', [now, ip, userId]);
}

export async function setUserBan(
  userId: string,
  isBanned: boolean,
  banUntil: number | null,
  banReason: string | null
): Promise<void> {
  const flag = isBanned ? 1 : 0;
  if (!isD1Configured()) {
    for (const u of memUsers.values()) {
      if (u.id === userId) {
        u.is_banned = flag;
        u.ban_until = isBanned ? banUntil : null;
        u.ban_reason = isBanned ? banReason : null;
      }
    }
    return;
  }
  await ensureD1Schema();
  await d1Query('UPDATE users SET is_banned = ?, ban_until = ?, ban_reason = ? WHERE id = ?', [
    flag,
    isBanned ? banUntil : null,
    isBanned ? banReason : null,
    userId,
  ]);
}

export async function promoteUserRole(userId: string, role: 'admin' | 'user'): Promise<void> {
  if (!isD1Configured()) {
    for (const u of memUsers.values()) {
      if (u.id === userId) u.role = role;
    }
    return;
  }
  await ensureD1Schema();
  await d1Query('UPDATE users SET role = ? WHERE id = ?', [role, userId]);
}

export async function listUsers(limit = 200): Promise<DbUser[]> {
  if (!isD1Configured()) {
    return Array.from(memUsers.values())
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit);
  }
  await ensureD1Schema();
  return d1Query<DbUser>('SELECT * FROM users ORDER BY created_at DESC LIMIT ?', [limit]);
}

export async function findIpBan(ip: string): Promise<DbIpBan | null> {
  const clean = ip.trim();
  if (!clean) return null;
  if (!isD1Configured()) {
    return memIpBans.get(clean) ?? null;
  }
  await ensureD1Schema();
  const rows = await d1Query<DbIpBan>('SELECT * FROM ip_bans WHERE ip = ? LIMIT 1', [clean]);
  return rows[0] ?? null;
}

export async function upsertIpBan(ban: DbIpBan): Promise<void> {
  const clean = ban.ip.trim();
  if (!clean) return;
  if (!isD1Configured()) {
    memIpBans.set(clean, {...ban, ip: clean});
    return;
  }
  await ensureD1Schema();
  await d1Query(
    `INSERT INTO ip_bans (ip, username, ban_until, ban_reason, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(ip) DO UPDATE SET
       username = excluded.username,
       ban_until = excluded.ban_until,
       ban_reason = excluded.ban_reason,
       created_at = excluded.created_at,
       created_by = excluded.created_by`,
    [clean, ban.username, ban.ban_until, ban.ban_reason, ban.created_at, ban.created_by]
  );
}

export async function removeIpBan(ip: string): Promise<void> {
  const clean = ip.trim();
  if (!isD1Configured()) {
    memIpBans.delete(clean);
    return;
  }
  await ensureD1Schema();
  await d1Query('DELETE FROM ip_bans WHERE ip = ?', [clean]);
}

export async function listIpBans(limit = 200): Promise<DbIpBan[]> {
  if (!isD1Configured()) {
    return Array.from(memIpBans.values())
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit);
  }
  await ensureD1Schema();
  return d1Query<DbIpBan>('SELECT * FROM ip_bans ORDER BY created_at DESC LIMIT ?', [limit]);
}

export async function logMessage(msg: DbMessage): Promise<void> {
  if (!isD1Configured()) {
    memMessages.unshift(msg);
    if (memMessages.length > 500) memMessages.length = 500;
    return;
  }
  await ensureD1Schema();
  await d1Query(
    `INSERT INTO messages (id, user_id, username, role, content, model_id, provider, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      msg.id,
      msg.user_id,
      msg.username,
      msg.role,
      msg.content.slice(0, 8000),
      msg.model_id,
      msg.provider,
      msg.ip,
      msg.created_at,
    ]
  );
}

export async function listMessages(limit = 150, usernameFilter?: string): Promise<DbMessage[]> {
  const safeLimit = Math.max(1, Math.min(300, limit));
  const cleanFilter = usernameFilter?.trim().toLowerCase() || '';

  if (!isD1Configured()) {
    const filtered = cleanFilter
      ? memMessages.filter((m) => m.username.toLowerCase().includes(cleanFilter))
      : memMessages;
    return filtered.slice(0, safeLimit);
  }
  await ensureD1Schema();
  if (cleanFilter) {
    return d1Query<DbMessage>(
      'SELECT * FROM messages WHERE LOWER(username) LIKE ? ORDER BY created_at DESC LIMIT ?',
      [`%${cleanFilter}%`, safeLimit]
    );
  }
  return d1Query<DbMessage>('SELECT * FROM messages ORDER BY created_at DESC LIMIT ?', [safeLimit]);
}

export async function deleteMessageById(id: string): Promise<void> {
  if (!isD1Configured()) {
    const idx = memMessages.findIndex((m) => m.id === id);
    if (idx !== -1) memMessages.splice(idx, 1);
    return;
  }
  await ensureD1Schema();
  await d1Query('DELETE FROM messages WHERE id = ?', [id]);
}

export async function createSession(session: DbSession): Promise<void> {
  if (!isD1Configured()) {
    memSessions.set(session.token_hash, session);
    return;
  }
  await ensureD1Schema();
  await d1Query(
    `INSERT INTO sessions (token_hash, user_id, username, ip, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      session.token_hash,
      session.user_id,
      session.username,
      session.ip,
      session.expires_at,
      session.created_at,
    ]
  );
}

export async function findSession(tokenHash: string): Promise<DbSession | null> {
  if (!isD1Configured()) {
    return memSessions.get(tokenHash) ?? null;
  }
  await ensureD1Schema();
  const rows = await d1Query<DbSession>(
    'SELECT * FROM sessions WHERE token_hash = ? LIMIT 1',
    [tokenHash]
  );
  return rows[0] ?? null;
}

export async function deleteSession(tokenHash: string): Promise<void> {
  if (!isD1Configured()) {
    memSessions.delete(tokenHash);
    return;
  }
  await ensureD1Schema();
  await d1Query('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
}

export async function revokeSessionsForUser(userId: string): Promise<void> {
  if (!isD1Configured()) {
    for (const [k, s] of memSessions.entries()) {
      if (s.user_id === userId) memSessions.delete(k);
    }
    return;
  }
  await ensureD1Schema();
  await d1Query('DELETE FROM sessions WHERE user_id = ?', [userId]);
}

export async function revokeSessionsForIp(ip: string): Promise<void> {
  const clean = ip.trim();
  if (!clean) return;
  if (!isD1Configured()) {
    for (const [k, s] of memSessions.entries()) {
      if (s.ip === clean) memSessions.delete(k);
    }
    return;
  }
  await ensureD1Schema();
  await d1Query('DELETE FROM sessions WHERE ip = ?', [clean]);
}
