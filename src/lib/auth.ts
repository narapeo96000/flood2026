import type { Context, MiddlewareHandler } from 'hono';
import { type Perms, loadOverrides, permsOf } from './perms';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv } from '../types';
import { clientIp, enc, fromB64url, b64url, hex, safeEqual, sha256Hex } from './util';
import { type Ctx, type S, issueToken, validateSession } from '../rpc/core';

export const ROLES = ['admin', 'affiliation', 'province', 'district', 'school', 'reporter'] as const;
export type Role = (typeof ROLES)[number];
export const STAFF_ROLES: Role[] = ['admin', 'affiliation', 'province', 'district'];

export interface Session {
  uid: string;
  username: string;
  fullname: string;
  role: Role;
  province: string | null;
  district: string | null;
  affiliation_id: string | null;
  school_id: string | null;
  ver: number;
  exp: number;
  perms?: Perms;
}

const SESSION_TTL_SEC = 24 * 60 * 60;
const PBKDF2_ITER = 100_000; // สูงสุดที่ Workers รองรับ
const LEGACY_V2_ITER = 1000; // PW_ITERATIONS ของ GAS เดิม

/* ---------- รหัสผ่าน ---------- */

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return `pbkdf2$${PBKDF2_ITER}$${b64url(salt)}$${b64url(bits)}`;
}

async function hmac(key: Uint8Array, msg: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, msg));
}

/** ตรวจรหัสผ่าน คืน legacy=true ถ้าเป็นแฮชแบบ GAS (ควรอัปเกรด) */
export async function verifyPassword(password: string, stored: string): Promise<{ ok: boolean; legacy: boolean }> {
  stored = String(stored || '');
  if (stored.startsWith('pbkdf2$')) {
    const [, iterS, saltS, hashS] = stored.split('$');
    const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromB64url(saltS), iterations: Number(iterS) },
      key,
      256
    );
    return { ok: safeEqual(b64url(bits), hashS), legacy: false };
  }
  if (stored.startsWith('v2$')) {
    // GAS: h = HMAC(key=salt, msg=password); วนซ้ำ h = HMAC(key=salt, msg=h) รวม 1000 รอบ
    const salt = stored.split('$')[1];
    const saltBytes = enc.encode(salt);
    let h = await hmac(saltBytes, enc.encode(password));
    for (let i = 1; i < LEGACY_V2_ITER; i++) h = await hmac(saltBytes, h);
    return { ok: safeEqual(`v2$${salt}$${hex(h)}`, stored), legacy: true };
  }
  if (/^[0-9a-f]{64}$/.test(stored)) {
    // GAS แบบเก่าสุด: SHA-256 ไม่มี salt
    return { ok: safeEqual(await sha256Hex(password), stored), legacy: true };
  }
  return { ok: false, legacy: false };
}

/* ---------- Session ----------
   ใช้ตาราง sessions ใน D1 ร่วมกับระบบรายงาน (/api/rpc): ล็อกอินที่หน้าใดก็ใช้ได้ทั้งสองหน้า
   หน้าเจ้าหน้าที่ส่ง token ผ่าน cookie HttpOnly, หน้าระบบรายงานส่งเป็นอาร์กิวเมนต์ (เหมือน GAS เดิม) */

export const COOKIE = 'fc_sess';

export function setSessionCookie(c: Context<AppEnv>, token: string | null) {
  if (token) setCookie(c, COOKIE, token, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: SESSION_TTL_SEC });
  else deleteCookie(c, COOKIE, { path: '/', secure: true });
}

const toSession = (s: S): Session => ({
  uid: s.userId, username: s.username, fullname: s.fullname, role: s.role as Role, province: s.province || null,
  district: s.district || null, affiliation_id: s.affiliation_id || null, school_id: s.school_id || null, ver: 0, exp: 0, perms: s.perms,
});

export async function createSession(c: Context<AppEnv>, user: Record<string, any>): Promise<Session & { token: string }> {
  const token = await issueToken(c.env.DB, user.id, Number(user.session_version || 1), null);
  setSessionCookie(c, token);
  return {
    token, uid: user.id, username: user.username, fullname: user.fullname || user.username, role: user.role,
    province: user.province || null, district: user.district || null, affiliation_id: user.affiliation_id || null,
    school_id: user.school_id || null, ver: Number(user.session_version || 1), exp: Date.now() + SESSION_TTL_SEC * 1000,
    perms: permsOf(user.role, await loadOverrides(c.env.DB)),
  };
}

export async function destroySession(c: Context<AppEnv>) {
  const token = getCookie(c, COOKIE);
  if (token && token.length <= 100) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  setSessionCookie(c, null);
}

export function rpcCtx(c: Context<AppEnv>): Ctx {
  return {
    env: c.env, db: c.env.DB, origin: new URL(c.req.url).origin, ip: clientIp(c.req.raw),
    waitUntil: (p) => c.executionCtx.waitUntil(p),
  };
}

export async function readSession(c: Context<AppEnv>): Promise<Session | null> {
  const s = await validateSession(rpcCtx(c), getCookie(c, COOKIE));
  return s && s.userId !== 'public' ? toSession(s) : null;
}

/** ต้องล็อกอิน และ (ถ้าระบุ) ต้องมีบทบาทตามที่กำหนด */
export function requireRole(roles?: Role[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const s = await readSession(c);
    if (!s) return c.json({ error: 'unauthorized', message: 'กรุณาเข้าสู่ระบบ' }, 401);
    if (roles && !roles.includes(s.role)) return c.json({ error: 'forbidden', message: 'ไม่มีสิทธิ์ใช้งานส่วนนี้' }, 403);
    c.set('session', s);
    await next();
  };
}

/** ต้องได้รับอนุญาตตามที่ผู้ดูแลระบบกำหนด (ใช้หลัง requireRole) */
export function requirePerm(key: string): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.get('session').perms?.[key] !== 2) return c.json({ error: 'forbidden', message: 'ผู้ดูแลระบบยังไม่อนุญาตให้บัญชีของท่านใช้งานส่วนนี้' }, 403);
    await next();
  };
}

/** กัน CSRF: คำขอที่เปลี่ยนข้อมูลต้องมาจากโดเมนเดียวกันและส่งเป็น JSON */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    const host = new URL(c.req.url).origin;
    if (origin && origin !== host) return c.json({ error: 'bad_origin' }, 403);
    const ct = c.req.header('content-type') || '';
    // /api/sync/* ใช้กุญแจ Bearer (ไม่ใช้ cookie) จึงไม่เสี่ยง CSRF และรับไฟล์รูปแบบ binary ได้
    const bearerSync = new URL(c.req.url).pathname.startsWith('/api/sync/') && !!c.req.header('authorization');
    if (c.req.method !== 'DELETE' && !bearerSync && !ct.includes('application/json')) return c.json({ error: 'json_required' }, 415);
  }
  await next();
};

export async function audit(db: D1Database, userId: string | null, action: string, target: string, detail?: unknown) {
  await db
    .prepare('INSERT INTO audit_log (user_id, action, target, detail) VALUES (?, ?, ?, ?)')
    .bind(userId, action, target, detail === undefined ? null : JSON.stringify(detail).slice(0, 2000))
    .run();
}
