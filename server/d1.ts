import {
  getUtcDayKey,
  roundCoins,
  STARTING_COINS,
  STAR_COOLDOWN_MS,
  STAR_STREAK_WINDOW_MS,
} from './economy.ts';

export interface DbUser {
  id: string;
  username: string;
  email: string | null;
  password_hash: string;
  role: 'admin' | 'user';
  coins: number;
  last_star_at: number | null;
  star_streak: number;
  signup_ip: string | null;
  signup_bonus_granted: number;
  created_at: number;
  last_login_at: number | null;
  last_ip: string | null;
  is_banned: number;
  ban_until: number | null; // null = permanent when is_banned === 1
  ban_reason: string | null;
}

export interface DbStarDrop {
  id: string;
  user_id: string;
  rarity: 'black_hole' | 'neutron' | 'supernova' | 'blue_giant' | 'yellow_dwarf';
  name: string;
  coins: number;
  streak_bonus: number;
  opened_at: number;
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
    meta?: {changes?: number};
  }>;
}

function normalizeUserRow(row: DbUser): DbUser {
  return {
    ...row,
    email: row.email ?? null,
    coins: Number.isFinite(Number(row.coins)) ? roundCoins(Number(row.coins)) : STARTING_COINS,
    last_star_at:
      row.last_star_at !== null && row.last_star_at !== undefined && Number(row.last_star_at) > 0
        ? Number(row.last_star_at)
        : null,
    star_streak: Number.isFinite(Number(row.star_streak)) ? Math.max(0, Math.floor(Number(row.star_streak))) : 0,
    signup_ip: row.signup_ip ?? null,
    signup_bonus_granted:
      row.signup_bonus_granted !== null && row.signup_bonus_granted !== undefined
        ? Number(row.signup_bonus_granted)
        : 1,
  };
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
const memStarHistory: DbStarDrop[] = [];
const memProviderDailyUsage = new Map<string, number>();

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
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','ip_bans','messages','sessions','star_history','provider_daily_usage')"
      );
      const existingSet = new Set(existing.map((r) => r.name));

      const statements: Array<[string, string]> = [
        [
          'users',
          `CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            username TEXT NOT NULL UNIQUE,
            email TEXT,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'user',
            coins REAL NOT NULL DEFAULT ${STARTING_COINS},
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
          )`,
        ],
        [
          'star_history',
          `CREATE TABLE IF NOT EXISTS star_history (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            rarity TEXT NOT NULL,
            name TEXT NOT NULL,
            coins REAL NOT NULL,
            streak_bonus REAL NOT NULL DEFAULT 0,
            opened_at INTEGER NOT NULL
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
        [
          'provider_daily_usage',
          `CREATE TABLE IF NOT EXISTS provider_daily_usage (
            provider TEXT NOT NULL,
            day_utc TEXT NOT NULL,
            request_count INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (provider, day_utc)
          )`,
        ],
      ];

      for (const [name, sql] of statements) {
        if (!existingSet.has(name)) {
          await d1Query(sql);
        }
      }

      // Idempotently migrate legacy `users` tables with missing economy columns
      const cols = await d1Query<{name: string}>('PRAGMA table_info(users)');
      const colNames = new Set(cols.map((c) => c.name));
      const migrations: Array<[string, string]> = [
        ['email', 'ALTER TABLE users ADD COLUMN email TEXT'],
        ['coins', `ALTER TABLE users ADD COLUMN coins REAL NOT NULL DEFAULT ${STARTING_COINS}`],
        ['last_star_at', 'ALTER TABLE users ADD COLUMN last_star_at INTEGER'],
        ['star_streak', 'ALTER TABLE users ADD COLUMN star_streak INTEGER NOT NULL DEFAULT 0'],
        ['signup_ip', 'ALTER TABLE users ADD COLUMN signup_ip TEXT'],
        ['signup_bonus_granted', 'ALTER TABLE users ADD COLUMN signup_bonus_granted INTEGER NOT NULL DEFAULT 1'],
      ];
      for (const [col, alterSql] of migrations) {
        if (!colNames.has(col)) {
          await d1Query(alterSql);
        }
      }

      // Ensure helpful indexes exist (safe with IF NOT EXISTS)
      await d1Query(
        'CREATE INDEX IF NOT EXISTS idx_star_history_user_time ON star_history(user_id, opened_at DESC)'
      );
      await d1Query(
        'CREATE INDEX IF NOT EXISTS idx_users_signup_ip ON users(signup_ip, created_at DESC)'
      );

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

export async function countRecentBonusAccountsByIp(ip: string, sinceTs: number): Promise<number> {
  const clean = ip.trim();
  if (!clean) return 0;
  if (!isD1Configured()) {
    let count = 0;
    for (const u of memUsers.values()) {
      if (
        (u.signup_ip === clean || u.last_ip === clean) &&
        u.signup_bonus_granted === 1 &&
        u.created_at >= sinceTs
      ) {
        count++;
      }
    }
    return count;
  }
  await ensureD1Schema();
  const rows = await d1Query<{cnt: number}>(
    `SELECT COUNT(*) as cnt FROM users
     WHERE (signup_ip = ? OR (signup_ip IS NULL AND last_ip = ?))
       AND signup_bonus_granted = 1
       AND created_at >= ?`,
    [clean, clean, sinceTs]
  );
  return Number(rows[0]?.cnt ?? 0);
}

export async function findUserByUsername(username: string): Promise<DbUser | null> {
  const key = username.trim().toLowerCase();
  if (!isD1Configured()) {
    const found = memUsers.get(key);
    return found ? normalizeUserRow(found) : null;
  }
  await ensureD1Schema();
  const rows = await d1Query<DbUser>('SELECT * FROM users WHERE username = ? LIMIT 1', [key]);
  return rows[0] ? normalizeUserRow(rows[0]) : null;
}

export async function findUserById(id: string): Promise<DbUser | null> {
  if (!isD1Configured()) {
    for (const u of memUsers.values()) {
      if (u.id === id) return normalizeUserRow(u);
    }
    return null;
  }
  await ensureD1Schema();
  const rows = await d1Query<DbUser>('SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
  return rows[0] ? normalizeUserRow(rows[0]) : null;
}

export async function createUser(user: DbUser): Promise<void> {
  const normalized: DbUser = normalizeUserRow({
    ...user,
    username: user.username.trim().toLowerCase(),
  });
  if (!isD1Configured()) {
    memUsers.set(normalized.username, normalized);
    return;
  }
  await ensureD1Schema();
  await d1Query(
    `INSERT INTO users (
      id, username, email, password_hash, role, coins, last_star_at, star_streak,
      signup_ip, signup_bonus_granted, created_at, last_login_at, last_ip, is_banned, ban_until, ban_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      normalized.id,
      normalized.username,
      normalized.email,
      normalized.password_hash,
      normalized.role,
      normalized.coins,
      normalized.last_star_at,
      normalized.star_streak,
      normalized.signup_ip,
      normalized.signup_bonus_granted,
      normalized.created_at,
      normalized.last_login_at,
      normalized.last_ip,
      normalized.is_banned,
      normalized.ban_until,
      normalized.ban_reason,
    ]
  );
}

export async function tryDeductCoins(
  userId: string,
  amount: number
): Promise<{ok: true; coins: number} | {ok: false; coins: number}> {
  const cost = roundCoins(amount);
  if (cost <= 0) {
    const user = await findUserById(userId);
    return {ok: true, coins: user?.coins ?? 0};
  }

  if (!isD1Configured()) {
    for (const u of memUsers.values()) {
      if (u.id === userId) {
        const current = roundCoins(u.coins);
        if (current < cost) {
          return {ok: false, coins: current};
        }
        u.coins = roundCoins(current - cost);
        return {ok: true, coins: u.coins};
      }
    }
    return {ok: false, coins: 0};
  }

  await ensureD1Schema();
  const rows = await d1Query<{coins: number}>(
    `UPDATE users
     SET coins = ROUND(coins - ?, 1)
     WHERE id = ? AND ROUND(coins, 1) >= ?
     RETURNING coins`,
    [cost, userId, cost]
  );
  if (rows.length > 0) {
    return {ok: true, coins: roundCoins(Number(rows[0].coins))};
  }
  const current = await findUserById(userId);
  return {ok: false, coins: current?.coins ?? 0};
}

export async function refundCoins(userId: string, amount: number): Promise<number> {
  const credit = roundCoins(amount);
  if (credit <= 0) {
    const u = await findUserById(userId);
    return u?.coins ?? 0;
  }

  if (!isD1Configured()) {
    for (const u of memUsers.values()) {
      if (u.id === userId) {
        u.coins = roundCoins(u.coins + credit);
        return u.coins;
      }
    }
    return 0;
  }

  await ensureD1Schema();
  const rows = await d1Query<{coins: number}>(
    `UPDATE users
     SET coins = ROUND(coins + ?, 1)
     WHERE id = ?
     RETURNING coins`,
    [credit, userId]
  );
  return rows[0] ? roundCoins(Number(rows[0].coins)) : 0;
}

export async function claimStarPopAtomically(params: {
  userId: string;
  dropId: string;
  rarity: DbStarDrop['rarity'];
  name: string;
  baseCoins: number;
  now: number;
}): Promise<
  | {
      ok: true;
      coins: number;
      lastStarAt: number;
      starStreak: number;
      streakBonus: number;
      drop: DbStarDrop;
    }
  | {
      ok: false;
      coins: number;
      lastStarAt: number | null;
      remainingMs: number;
    }
> {
  const eligibleBefore = params.now - STAR_COOLDOWN_MS;
  const user = await findUserById(params.userId);
  if (!user) {
    return {ok: false, coins: 0, lastStarAt: null, remainingMs: STAR_COOLDOWN_MS};
  }

  if (user.last_star_at !== null && user.last_star_at > eligibleBefore) {
    return {
      ok: false,
      coins: user.coins,
      lastStarAt: user.last_star_at,
      remainingMs: Math.max(0, user.last_star_at + STAR_COOLDOWN_MS - params.now),
    };
  }

  const continuedStreak =
    user.last_star_at !== null && params.now - user.last_star_at <= STAR_STREAK_WINDOW_MS
      ? user.star_streak + 1
      : 1;
  const streakBonus = Math.min(5, Math.floor(continuedStreak / 3));
  const totalAward = roundCoins(params.baseCoins + streakBonus);

  const drop: DbStarDrop = {
    id: params.dropId,
    user_id: params.userId,
    rarity: params.rarity,
    name: params.name,
    coins: roundCoins(params.baseCoins),
    streak_bonus: streakBonus,
    opened_at: params.now,
  };

  if (!isD1Configured()) {
    for (const u of memUsers.values()) {
      if (u.id === params.userId) {
        if (u.last_star_at !== null && u.last_star_at > eligibleBefore) {
          return {
            ok: false,
            coins: roundCoins(u.coins),
            lastStarAt: u.last_star_at,
            remainingMs: Math.max(0, u.last_star_at + STAR_COOLDOWN_MS - params.now),
          };
        }
        u.coins = roundCoins(u.coins + totalAward);
        u.last_star_at = params.now;
        u.star_streak = continuedStreak;
        memStarHistory.unshift(drop);
        return {
          ok: true,
          coins: u.coins,
          lastStarAt: params.now,
          starStreak: continuedStreak,
          streakBonus,
          drop,
        };
      }
    }
    return {ok: false, coins: 0, lastStarAt: null, remainingMs: STAR_COOLDOWN_MS};
  }

  await ensureD1Schema();
  // Guarded atomic UPDATE guarantees concurrent double-taps cannot claim twice within 24h
  const rows = await d1Query<{coins: number; last_star_at: number; star_streak: number}>(
    `UPDATE users
     SET coins = ROUND(coins + ?, 1),
         last_star_at = ?,
         star_streak = ?
     WHERE id = ? AND (last_star_at IS NULL OR last_star_at <= ?)
     RETURNING coins, last_star_at, star_streak`,
    [totalAward, params.now, continuedStreak, params.userId, eligibleBefore]
  );

  if (rows.length === 0) {
    const fresh = await findUserById(params.userId);
    const last = fresh?.last_star_at ?? params.now;
    return {
      ok: false,
      coins: fresh?.coins ?? 0,
      lastStarAt: fresh?.last_star_at ?? null,
      remainingMs: Math.max(0, last + STAR_COOLDOWN_MS - params.now),
    };
  }

  await d1Query(
    `INSERT INTO star_history (id, user_id, rarity, name, coins, streak_bonus, opened_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [drop.id, drop.user_id, drop.rarity, drop.name, drop.coins, drop.streak_bonus, drop.opened_at]
  );

  return {
    ok: true,
    coins: roundCoins(Number(rows[0].coins)),
    lastStarAt: Number(rows[0].last_star_at),
    starStreak: Number(rows[0].star_streak),
    streakBonus,
    drop,
  };
}

export async function listStarHistory(userId: string, limit = 20): Promise<DbStarDrop[]> {
  const safeLimit = Math.max(1, Math.min(50, limit));
  if (!isD1Configured()) {
    return memStarHistory
      .filter((r) => r.user_id === userId)
      .sort((a, b) => b.opened_at - a.opened_at)
      .slice(0, safeLimit);
  }
  await ensureD1Schema();
  const rows = await d1Query<DbStarDrop>(
    'SELECT * FROM star_history WHERE user_id = ? ORDER BY opened_at DESC LIMIT ?',
    [userId, safeLimit]
  );
  return rows.map((r) => ({
    ...r,
    coins: Number(r.coins),
    streak_bonus: Number(r.streak_bonus),
    opened_at: Number(r.opened_at),
  }));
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
      .map(normalizeUserRow)
      .sort((a, b) => b.created_at - a.created_at)
      .slice(0, limit);
  }
  await ensureD1Schema();
  const rows = await d1Query<DbUser>('SELECT * FROM users ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map(normalizeUserRow);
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

export async function getProviderDailyUsageCount(
  provider: string,
  now = Date.now()
): Promise<{used: number; dayUtc: string}> {
  const dayUtc = getUtcDayKey(now);
  const key = `${provider}:${dayUtc}`;
  if (!isD1Configured()) {
    return {used: memProviderDailyUsage.get(key) ?? 0, dayUtc};
  }
  await ensureD1Schema();
  const rows = await d1Query<{request_count: number}>(
    'SELECT request_count FROM provider_daily_usage WHERE provider = ? AND day_utc = ? LIMIT 1',
    [provider, dayUtc]
  );
  return {used: Number(rows[0]?.request_count ?? 0), dayUtc};
}

/**
 * Atomically checks and increments a provider's UTC daily request counter.
 * Guarantees concurrent requests cannot exceed the daily cap.
 */
export async function tryConsumeProviderDailyQuota(
  provider: string,
  limit: number,
  now = Date.now()
): Promise<{allowed: boolean; used: number; limit: number; dayUtc: string}> {
  const safeLimit = Math.max(0, Math.floor(limit));
  const dayUtc = getUtcDayKey(now);
  const key = `${provider}:${dayUtc}`;

  if (safeLimit === 0) {
    const cur = await getProviderDailyUsageCount(provider, now);
    return {allowed: false, used: cur.used, limit: safeLimit, dayUtc};
  }

  if (!isD1Configured()) {
    const current = memProviderDailyUsage.get(key) ?? 0;
    if (current >= safeLimit) {
      return {allowed: false, used: current, limit: safeLimit, dayUtc};
    }
    const next = current + 1;
    memProviderDailyUsage.set(key, next);
    return {allowed: true, used: next, limit: safeLimit, dayUtc};
  }

  await ensureD1Schema();
  const rows = await d1Query<{request_count: number}>(
    `INSERT INTO provider_daily_usage (provider, day_utc, request_count, updated_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(provider, day_utc) DO UPDATE SET
       request_count = request_count + 1,
       updated_at = excluded.updated_at
     WHERE provider_daily_usage.request_count < ?
     RETURNING request_count`,
    [provider, dayUtc, now, safeLimit]
  );

  if (rows.length > 0) {
    return {
      allowed: true,
      used: Number(rows[0].request_count),
      limit: safeLimit,
      dayUtc,
    };
  }

  const cur = await getProviderDailyUsageCount(provider, now);
  return {allowed: false, used: cur.used, limit: safeLimit, dayUtc};
}

