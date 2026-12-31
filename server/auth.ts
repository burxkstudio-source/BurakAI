import crypto from 'crypto';
import type {Request} from 'express';
import {
  findIpBan,
  findSession,
  findUserById,
  removeIpBan,
  setUserBan,
  type DbUser,
} from './d1.ts';

export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 14; // 14 days

export interface ActiveBanInfo {
  scope: 'ip' | 'user';
  username: string | null;
  ip: string | null;
  reason: string;
  banUntil: number | null; // null = permanent
  remainingMs: number | null; // null = permanent
}

export function normalizeUsername(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function validateUsername(username: string): string | null {
  if (username.length < 3 || username.length > 24) {
    return 'Kullanıcı adı 3 ile 24 karakter arasında olmalıdır.';
  }
  if (!/^[a-z0-9._-]+$/.test(username)) {
    return 'Kullanıcı adı yalnızca harf, rakam, nokta, alt çizgi ve tire içerebilir.';
  }
  return null;
}

export function validatePassword(password: unknown): string | null {
  if (typeof password !== 'string' || password.length < 6) {
    return 'Şifre en az 6 karakter olmalıdır.';
  }
  if (password.length > 128) {
    return 'Şifre en fazla 128 karakter olabilir.';
  }
  return null;
}

const PBKDF2_ITERATIONS = 100_000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function hashPassword(password: string): Promise<string> {
  const saltBytes = crypto.randomBytes(16);
  const key = await crypto.webcrypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.webcrypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes,
      iterations: PBKDF2_ITERATIONS,
    },
    key,
    256
  );
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToHex(saltBytes)}$${bytesToHex(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts[0] === 'pbkdf2' && parts.length === 4) {
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const hashHex = parts[3];
    if (!Number.isFinite(iterations) || iterations < 10_000 || !saltHex || !hashHex) return false;
    try {
      const saltBytes = hexToBytes(saltHex);
      const expected = hexToBytes(hashHex);
      const key = await crypto.webcrypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(password),
        'PBKDF2',
        false,
        ['deriveBits']
      );
      const bits = await crypto.webcrypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          hash: 'SHA-256',
          salt: saltBytes,
          iterations,
        },
        key,
        expected.length * 8
      );
      return constantTimeEqual(new Uint8Array(bits), expected);
    } catch {
      return false;
    }
  }

  // Legacy Node.js scrypt format compatibility
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hashHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function extractClientIp(req: Request): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim().split(',')[0].trim();
  }
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  const remote = req.socket?.remoteAddress || 'unknown';
  return remote.replace(/^::ffff:/, '');
}

export const SESSION_COOKIE_NAME = 'burakai_session';

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const raw of parts) {
    const idx = raw.indexOf('=');
    if (idx <= 0) continue;
    const key = raw.slice(0, idx).trim();
    if (key === name) {
      const val = raw.slice(idx + 1).trim();
      try {
        return val ? decodeURIComponent(val) : null;
      } catch {
        return val || null;
      }
    }
  }
  return null;
}

export function buildSessionCookieHeader(
  token: string | null,
  req: Pick<Request, 'secure' | 'headers'>
): string {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const isHttps = Boolean(req.secure || proto.includes('https'));
  const sameSite = isHttps ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
  if (!token) {
    return `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; ${sameSite}`;
  }
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAgeSec}; HttpOnly; ${sameSite}`;
}

export function extractBearerToken(req: Pick<Request, 'headers'>): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  return parseCookieValue(
    typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined,
    SESSION_COOKIE_NAME
  );
}

export async function checkActiveIpBan(ip: string): Promise<ActiveBanInfo | null> {
  if (!ip || ip === 'unknown') return null;
  const ban = await findIpBan(ip);
  if (!ban) return null;
  const now = Date.now();
  if (ban.ban_until !== null && ban.ban_until <= now) {
    await removeIpBan(ip);
    return null;
  }
  return {
    scope: 'ip',
    username: ban.username,
    ip: ban.ip,
    reason: ban.ban_reason || 'Platform kurallarını ihlal.',
    banUntil: ban.ban_until,
    remainingMs: ban.ban_until === null ? null : Math.max(0, ban.ban_until - now),
  };
}

export async function checkActiveUserBan(user: DbUser): Promise<ActiveBanInfo | null> {
  if (user.is_banned !== 1) return null;
  const now = Date.now();
  if (user.ban_until !== null && user.ban_until <= now) {
    await setUserBan(user.id, false, null, null);
    return null;
  }
  return {
    scope: 'user',
    username: user.username,
    ip: user.last_ip,
    reason: user.ban_reason || 'Platform kurallarını ihlal.',
    banUntil: user.ban_until,
    remainingMs: user.ban_until === null ? null : Math.max(0, user.ban_until - now),
  };
}

export interface AuthResult {
  user: DbUser;
  tokenHash: string;
  ip: string;
}

export async function authenticateToken(
  token: string | null,
  ip: string
): Promise<{ok: true; auth: AuthResult} | {ok: false; status: number; error: string; ban?: ActiveBanInfo}> {
  if (!token) {
    const ipBan = await checkActiveIpBan(ip);
    if (ipBan) {
      return {
        ok: false,
        status: 403,
        error: 'IP adresiniz geçici veya kalıcı olarak engellendi.',
        ban: ipBan,
      };
    }
    return {ok: false, status: 401, error: 'Oturum açmanız gerekiyor.'};
  }

  const tokenHash = hashSessionToken(token);
  const [ipBan, session] = await Promise.all([checkActiveIpBan(ip), findSession(tokenHash)]);
  if (ipBan) {
    return {
      ok: false,
      status: 403,
      error: 'IP adresiniz geçici veya kalıcı olarak engellendi.',
      ban: ipBan,
    };
  }

  if (!session || session.expires_at <= Date.now()) {
    return {ok: false, status: 401, error: 'Oturum süresi doldu. Lütfen tekrar giriş yapın.'};
  }

  const user = await findUserById(session.user_id);
  if (!user) {
    return {ok: false, status: 401, error: 'Kullanıcı hesabı bulunamadı.'};
  }

  const userBan = await checkActiveUserBan(user);
  if (userBan) {
    return {
      ok: false,
      status: 403,
      error: 'Hesabınız engellendi.',
      ban: userBan,
    };
  }

  return {ok: true, auth: {user, tokenHash, ip}};
}

export function hasBearerHeader(req: Pick<Request, 'headers'>): boolean {
  const auth = req.headers.authorization;
  return typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ') && auth.slice(7).trim().length > 0;
}

export function verifyCsrfOrigin(req: Pick<Request, 'headers'>): boolean {
  // Requests explicitly authenticated via Authorization Bearer header are immune to cookie CSRF
  if (hasBearerHeader(req)) return true;
  // Only enforce on requests that carry a session cookie
  const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
  if (!cookieHeader.includes(`${SESSION_COOKIE_NAME}=`)) return true;

  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const secFetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'].toLowerCase() : '';
  if (secFetchSite === 'cross-site') return false;

  if (!originHeader) {
    // Allow non-browser same-origin clients that omit Origin, unless explicitly cross-site
    return secFetchSite !== 'cross-site';
  }

  try {
    const originHost = new URL(originHeader).host.toLowerCase();
    const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    if (!rawHost) return false;
    return originHost === rawHost;
  } catch {
    return false;
  }
}

export function sanitizePublicUser(user: DbUser) {
  return {
    id: user.id,
    username: user.username,
    email: user.email ?? null,
    role: user.role,
    coins: user.coins,
    lastStarAt: user.last_star_at,
    starStreak: user.star_streak,
    signupBonusGranted: user.signup_bonus_granted === 1,
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at,
    lastIp: user.last_ip,
    isBanned: user.is_banned === 1,
    banUntil: user.ban_until,
    banReason: user.ban_reason,
  };
}
