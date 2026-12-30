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

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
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

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    return token || null;
  }
  return null;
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
  const ipBan = await checkActiveIpBan(ip);
  if (ipBan) {
    return {
      ok: false,
      status: 403,
      error: 'IP adresiniz geçici veya kalıcı olarak engellendi.',
      ban: ipBan,
    };
  }

  if (!token) {
    return {ok: false, status: 401, error: 'Oturum açmanız gerekiyor.'};
  }

  const tokenHash = hashSessionToken(token);
  const session = await findSession(tokenHash);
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

export function sanitizePublicUser(user: DbUser) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.created_at,
    lastLoginAt: user.last_login_at,
    lastIp: user.last_ip,
    isBanned: user.is_banned === 1,
    banUntil: user.ban_until,
    banReason: user.ban_reason,
  };
}
