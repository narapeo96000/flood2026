/* แกนกลางของ RPC ที่เข้ากันได้กับระบบรายงานเดิม (GAS)
   - ทุกฟังก์ชันรับ token เป็นอาร์กิวเมนต์แรก เหมือน google.script.run เดิม
   - error ใช้รหัสเดิม: SESSION_EXPIRED, ACCESS_DENIED, REPORT_LOCKED, NOT_FOUND, INVALID_REPORT */
import type { Env } from '../types';

import { FN_PERM, PERM_KEY, type Perms, applies, parseOverrides, permsOf } from '../lib/perms';
import { randomToken, sha256Hex } from '../lib/util';

export class RpcError extends Error {}
export const fail = (code: string) => new RpcError(code);

export interface S {
  userId: string; // 'public' = ผู้ใช้ทั่วไป
  username: string;
  fullname: string;
  role: Role;
  province: string;
  district: string;
  school_id: string;
  affiliation_id: string;
  pid: string;
  tokenHash: string;
  /** สิทธิ์ตามที่ผู้ดูแลระบบกำหนด (lib/perms.ts) */
  perms?: Perms;
}
/** ผู้ใช้นี้ได้รับอนุญาตให้ใช้ส่วนนี้หรือไม่ */
export const can = (s: { perms?: Perms }, key: string) => s.perms?.[key] === 2;

export interface Ctx {
  env: Env;
  db: D1Database;
  origin: string;
  ip: string;
  waitUntil: (p: Promise<unknown>) => void;
  /** ชื่อฟังก์ชัน RPC ที่เรียก (ใช้ตรวจสิทธิ์ใน requireAuth) */
  fn?: string;
  /** token จาก cookie (ใช้ร่วมกับหน้าเจ้าหน้าที่) และตัวตั้ง cookie — มีเฉพาะเมื่อเรียกผ่าน HTTP */
  cookieToken?: string;
  /** ผู้เรียกที่ยืนยันตัวตนแล้ว (ใช้บันทึก usage_log) */
  actor?: { userId: string; username: string; role: string };
  setCookie?: (token: string | null) => void;
}

/* ---------------- ค่าคงที่ (ตรงกับ GAS) ---------------- */
export const SESSION_TTL_MS = 24 * 3600e3;
export const SESSION_IDLE_SEC = 6 * 3600;
export const PUBLIC_TTL_MS = 24 * 3600e3; // เดิม 2 ชม. ตายตัว → ตอนนี้ไม่ใช้งาน 2 ชม. จึงหมดอายุ (ยังเป็นเจ้าของรายงานที่ส่งได้ทั้งวัน)
export const PUBLIC_IDLE_SEC = 2 * 3600;
export const PW_MIN_LENGTH = 8;
export const SEVERE_CM = 60;
export const RISK_CM = 30;
export const PUBLIC_DASHBOARD = true;
/** ผู้ที่ไม่เข้าสู่ระบบ (public token) ดูรายงานได้อย่างเดียว — สร้าง/แก้ไข/แนบรูป/ความเสียหาย ต้องเข้าสู่ระบบ */
export const PUBLIC_CAN_REPORT = false;

export const PLACE_TYPES = ['โรงเรียน', 'ศพด.', 'ปอเนาะ', 'ตาดีกา', 'มัสยิด', 'วัด'];
export const DEFAULT_PLACE_TYPE = 'โรงเรียน';
export const TEACHING_PLACE_TYPES = ['โรงเรียน', 'ศพด.', 'ปอเนาะ', 'ตาดีกา'];
export const SCHOOL_STATUS_VALUES = ['เรียนปกติ', 'หยุดทำการสอน', 'เรียนออนไลน์'];
export const WORSHIP_STATUS_VALUES = ['สามารถปฏิบัติศาสนกิจได้', 'ไม่สามารถปฏิบัติศาสนกิจได้'];
export const REPORT_STATUSES = ['pending', 'approved', 'rejected'];
export const ALLOWED_ROLES: readonly string[] = ['admin', 'affiliation', 'province', 'district', 'school', 'reporter'];
export type Role = 'admin' | 'affiliation' | 'province' | 'district' | 'school' | 'reporter';

/* ---------------- helpers ---------------- */
export const norm = (v: unknown) => String(v == null ? '' : v).trim();
export const normUser = (v: unknown) => norm(v).toLowerCase();
export const str = (v: unknown, max: number) => norm(v).slice(0, max);
export const isActive = (v: unknown) => v === true || v === 1 || String(v).toLowerCase() === 'true';
export function toNum(v: unknown, min: number, max: number) {
  let n = parseFloat(String(v == null ? '' : v).replace(/,/g, ''));
  if (!isFinite(n)) n = 0;
  return Math.min(Math.max(n, min), max);
}
export const num = (v: unknown) => {
  const n = parseFloat(String(v));
  return isFinite(n) ? n : 0;
};
export const int = (v: unknown) => parseInt(String(v), 10) || 0;
export const r2 = (n: number) => Math.round(n * 100) / 100;

/** วัน-เวลาตามเวลาไทย (UTC+7 ไม่มี DST) */
export const thDate = (d: Date) => new Date(d.getTime() + 7 * 3600e3);
export const todayTH = (offsetDays = 0) => thDate(new Date(Date.now() + offsetDays * 864e5)).toISOString().slice(0, 10);
export function ymd(v: unknown): string {
  if (v === '' || v == null) return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(v as string);
  return isNaN(d.getTime()) ? '' : thDate(d).toISOString().slice(0, 10);
}
export function validDate(v: unknown): string | null {
  const s = norm(v);
  if (!s) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;   // 2026-02-31 → ไม่ถูกต้อง
}

export function placeTypeOf(r: any) {
  const t = norm(r && r.place_type);
  return PLACE_TYPES.includes(t) ? t : DEFAULT_PLACE_TYPE;
}
export const hasTeaching = (r: any) => TEACHING_PLACE_TYPES.includes(placeTypeOf(r));
export const isReligious = (r: any) => ['วัด', 'มัสยิด'].includes(placeTypeOf(r));
export function statusValuesFor(r: any) {
  const t = placeTypeOf(r);
  if (t === 'วัด' || t === 'มัสยิด') return WORSHIP_STATUS_VALUES;
  if (t === 'ศพด.' || t === 'ตาดีกา') return ['เรียนปกติ', 'หยุดทำการสอน'];
  return SCHOOL_STATUS_VALUES;
}
export function statusOf(r: any) {
  const v = norm(r && r.teaching_status);
  if (v === 'เรียนออนไลน์' && placeTypeOf(r) === 'ศพด.') return v;
  return statusValuesFor(r).includes(v) ? v : '';
}
export const normSchoolCode = (v: unknown) =>
  norm(v).replace(/^'/, '').replace(/\s+/g, '').replace(/[^0-9A-Za-z-]/g, '').slice(0, 20);
export const severityOf = (cm: unknown) => {
  const n = num(cm);
  return n >= SEVERE_CM ? 'severe' : n >= RISK_CM ? 'risk' : 'normal';
};
export function floodStatusOf(cm: unknown) {
  const n = parseFloat(String(cm)) || 0;
  if (n >= SEVERE_CM) return 'ท่วมหนัก';
  if (n >= RISK_CM) return 'ท่วมปานกลาง';
  if (n > 0) return 'ท่วมเล็กน้อย';
  return 'ไม่มีน้ำท่วม';
}
export const NO_AFFILIATION = 'ไม่ระบุ';
export const affOf = (r: any) => norm(r.affiliation) || NO_AFFILIATION;

const TH_BOUNDS = { latMin: 5.0, latMax: 21.0, lngMin: 97.0, lngMax: 106.0 };
export function parseCoords(lat: unknown, lng: unknown): { lat?: number; lng?: number; empty?: boolean; error?: string } {
  const a = norm(lat), o = norm(lng);
  if (!a && !o) return { empty: true };
  const la = parseFloat(a), lo = parseFloat(o);
  if (!isFinite(la) || !isFinite(lo)) return { error: 'กรุณากรอกละติจูดและลองจิจูดให้ครบเป็นตัวเลข' };
  const inTH = (x: number, y: number) => x >= TH_BOUNDS.latMin && x <= TH_BOUNDS.latMax && y >= TH_BOUNDS.lngMin && y <= TH_BOUNDS.lngMax;
  if (!inTH(la, lo) && inTH(lo, la)) return { error: 'ดูเหมือนพิมพ์ละติจูดกับลองจิจูดสลับกัน (ละติจูดของไทยอยู่ราว 5–21 ลองจิจูดราว 97–106)' };
  if (Math.abs(la) > 90 || Math.abs(lo) > 180) return { error: 'พิกัดไม่ถูกต้อง' };
  if (!inTH(la, lo)) return { error: 'พิกัดอยู่นอกประเทศไทย ตรวจสอบว่าสลับละติจูดกับลองจิจูดหรือไม่ (ตัวอย่าง: ละติจูด 13.7563, ลองจิจูด 100.5018)' };
  return { lat: Math.round(la * 1e6) / 1e6, lng: Math.round(lo * 1e6) / 1e6 };
}

/** แถวจาก D1 → รูปแบบเดียวกับที่ GAS อ่านจากชีต (null → '') */
export function blank<T extends Record<string, any>>(row: T): T {
  const o: any = {};
  for (const k of Object.keys(row)) o[k] = row[k] == null ? '' : row[k];
  return o;
}

/* ---------------- ตัวนับจำกัดอัตรา (D1) ---------------- */
/** บวก amount เข้าตัวนับในหน้าต่างเวลา คืน false ถ้าเกิน limit */
export async function rateTake(db: D1Database, key: string, amount: number, limit: number, windowSec: number) {
  const now = Date.now();
  const row = await db
    .prepare(
      `INSERT INTO counters (key, n, expires_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET
         n = CASE WHEN counters.expires_at < ?4 THEN ?2 ELSE counters.n + ?2 END,
         expires_at = CASE WHEN counters.expires_at < ?4 THEN ?3 ELSE counters.expires_at END
       RETURNING n`
    )
    .bind(key, amount, now + windowSec * 1000, now)
    .first<{ n: number }>();
  return !!row && row.n <= limit;
}
export async function counterGet(db: D1Database, key: string) {
  const r = await db.prepare('SELECT n, expires_at FROM counters WHERE key = ?').bind(key).first<{ n: number; expires_at: number }>();
  return r && r.expires_at > Date.now() ? r.n : 0;
}
export async function counterAdd(db: D1Database, key: string, windowSec: number) {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO counters (key, n, expires_at) VALUES (?1, 1, ?2)
       ON CONFLICT(key) DO UPDATE SET n = CASE WHEN counters.expires_at < ?3 THEN 1 ELSE counters.n + 1 END,
         expires_at = CASE WHEN counters.expires_at < ?3 THEN ?2 ELSE counters.expires_at END`
    )
    .bind(key, now + windowSec * 1000, now)
    .run();
}

/* ---------------- Session (token) ---------------- */
export async function issueToken(db: D1Database, userId: string | null, ver: number, pid: string | null) {
  const token = randomToken(32);
  const now = Date.now();
  const pub = !userId;
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, pid, ver, expires_at, idle_sec, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(await sha256Hex(token), userId, pid, ver, now + (pub ? PUBLIC_TTL_MS : SESSION_TTL_MS), pub ? PUBLIC_IDLE_SEC : SESSION_IDLE_SEC, now)
    .run();
  return token;
}

export async function validateSession(ctx: Ctx, token: unknown): Promise<S | null> {
  const t = norm(token);
  if (!t || t.length > 100) return null;
  const h = await sha256Hex(t);
  const row = await ctx.db
    .prepare(
      `SELECT s.user_id, s.pid, s.ver, s.expires_at, s.idle_sec, s.last_seen,
              u.username, u.fullname, u.role, u.province, u.district, u.school_id, u.affiliation_id, u.status, u.session_version,
              (SELECT value FROM settings WHERE key = '${PERM_KEY}') AS perm_json
       FROM sessions s LEFT JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`
    )
    .bind(h)
    .first<any>();
  if (!row) return null;
  const now = Date.now();
  const dead =
    now > row.expires_at ||
    now - row.last_seen > row.idle_sec * 1000 ||
    (row.user_id && (row.status !== 'active' || Number(row.session_version) !== Number(row.ver) || !ALLOWED_ROLES.includes(row.role)));
  if (dead) {
    await ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(h).run();
    return null;
  }
  // ต่ออายุแบบเลื่อน (เขียนไม่เกินทุก 5 นาที เพื่อลดการเขียน)
  if (now - row.last_seen > 5 * 60e3) {
    ctx.waitUntil(ctx.db.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').bind(now, h).run());
  }
  const over = parseOverrides(row.perm_json);
  if (!row.user_id) {
    return {
      perms: permsOf('public', over),
      userId: 'public', username: 'public', fullname: 'ผู้รายงาน (ทั่วไป)', role: 'reporter',
      province: '', district: '', school_id: '', affiliation_id: '', pid: row.pid || '', tokenHash: h,
    };
  }
  return {
    perms: permsOf(row.role, over),
    userId: row.user_id, username: row.username || '', fullname: row.fullname || row.username || '', role: row.role,
    province: row.province || '', district: row.district || '', school_id: row.school_id || '',
    affiliation_id: row.affiliation_id || '', pid: '', tokenHash: h,
  };
}

export async function requireAuth(ctx: Ctx, token: unknown) {
  const s = await validateSession(ctx, token);
  if (!s) throw fail('SESSION_EXPIRED');
  ctx.actor = { userId: s.userId, username: s.username, role: s.role };
  const need = ctx.fn ? FN_PERM[ctx.fn] : undefined;
  if (need && !can(s, need)) {
    const isPublic = s.userId === 'public';
    if (isPublic && need === 'report_create') throw fail('LOGIN_REQUIRED');
    throw fail(applies(isPublic ? 'public' : s.role, need) ? 'PERM_OFF' : 'ACCESS_DENIED');
  }
  return s;
}
export async function requireRole(ctx: Ctx, token: unknown, roles: string[]) {
  const s = await requireAuth(ctx, token);
  if (!roles.includes(s.role)) throw fail('ACCESS_DENIED');
  return s;
}
export const userView = (s: S) => ({
  id: s.userId, username: s.username, fullname: s.fullname, role: s.role,
  province: s.province, district: s.district, school_id: s.school_id, affiliation_id: s.affiliation_id,
  perms: s.perms,
});

/* ---------------- กฎสิทธิ์รายงาน (AccessControl.gs) ---------------- */
export const LOCKED_STATUSES = ['approved'];
export const WRITE_ROLES = ['admin', 'school', 'reporter'];

export const creatorId = (s: S) => (s.userId === 'public' ? 'public:' + (s.pid || '') : String(s.userId));
export function isOwner(s: S, r: any) {
  const rid = norm(r.reporter_id);
  if (!rid) return false;
  if (rid === creatorId(s)) return true;
  return s.userId !== 'public' && rid === norm(s.username);
}
/** อยู่ในพื้นที่/หน่วยงานที่รับผิดชอบตามบทบาท (ใช้กับยอดสรุปและการรับเรื่อง) */
export function inScope(s: S, r: any) {
  switch (s.role) {
    case 'admin':
      return true;
    case 'affiliation':
      return !!s.affiliation_id && affOf(r) === s.affiliation_id && (!s.province || norm(r.province) === s.province);
    case 'province':
      return !!s.province && norm(r.province) === norm(s.province);
    case 'district':
      return !!s.district && norm(r.province) === norm(s.province) && norm(r.district) === norm(s.district);
    case 'school':
      return !!s.school_id && norm(r.school_id) === norm(s.school_id);
    case 'reporter':
      return isOwner(s, r);
    default:
      return false;
  }
}
/** ผู้สร้างรายงานเห็นรายงานของตนเสมอ ไม่ว่าบทบาทใด */
export const canSeeReport = (s: S, r: any) => inScope(s, r) || isOwner(s, r);
export const scopeReports = (s: S, list: any[]) => list.filter((r) => inScope(s, r));
/** รับเรื่อง/ไม่รับ: admin ทุกฉบับ · บทบาทที่ได้รับอนุญาต เฉพาะพื้นที่ตน และไม่ใช่รายงานที่ตนสร้างเอง */
export const canApprove = (s: S, r: any) => s.role === 'admin' || (can(s, 'report_approve') && inScope(s, r) && !isOwner(s, r));
/** ลบ: admin ทุกฉบับ · บทบาทที่ได้รับอนุญาต เฉพาะขอบเขตตนและยังไม่รับเรื่อง */
export const canDelete = (s: S, r: any) =>
  s.role === 'admin' || (s.userId !== 'public' && can(s, 'report_delete') && canSeeReport(s, r) && !LOCKED_STATUSES.includes(norm(r.status)));
/** หน่วยงานในทะเบียนที่อยู่ในความรับผิดชอบ */
export function schoolInScope(s: S, x: any) {
  switch (s.role) {
    case 'admin': return true;
    case 'province': return !!s.province && norm(x.province) === norm(s.province);
    case 'district': return !!s.district && norm(x.province) === norm(s.province) && norm(x.district) === norm(s.district);
    case 'affiliation': return !!s.affiliation_id && norm(x.affiliation_id) === s.affiliation_id;
    default: return false;
  }
}
export const isPublicVisible = (r: any) => norm(r.status) === 'approved';
export const canReadReport = (s: S, r: any) => canSeeReport(s, r) || (s.userId === 'public' && PUBLIC_DASHBOARD && isPublicVisible(r));

const PRIVATE_FIELDS = ['reporter_id', 'reporter_name', 'reporter_phone', 'approved_by', 'image_folder_id'];
const DATE_FIELDS = ['report_date', 'flood_start', 'flood_end'];
export function reportToClient(s: S, r: any) {
  const o: any = { ...r };
  for (const k of DATE_FIELDS) o[k] = ymd(o[k]);
  o.place_type = placeTypeOf(r);
  if (s.role !== 'admin') {
    if (!canSeeReport(s, r)) for (const k of PRIVATE_FIELDS) delete o[k];
    delete o.reporter_phone;
    delete o.image_folder_id;
  }
  return o;
}

/* ---------------- อ่านข้อมูล ---------------- */
export function reportRow(row: any) {
  const o = blank(row);
  o.image_folder_id = o.legacy_image_folder_id;
  delete o.legacy_image_folder_id;
  delete o.updated_at;
  delete o.client_id;
  return o;
}
export async function loadReports(db: D1Database): Promise<any[]> {
  const { results } = await db.prepare('SELECT * FROM reports').all();
  return results.map(reportRow);
}
export async function getReportRaw(db: D1Database, id: unknown) {
  const r = await db.prepare('SELECT * FROM reports WHERE id = ?').bind(norm(id)).first();
  return r ? reportRow(r) : null;
}
export async function assertReportAccess(ctx: Ctx, s: S, reportId: unknown, mode: 'read' | 'write') {
  if (!reportId) throw fail('INVALID_REPORT');
  const r = await getReportRaw(ctx.db, reportId);
  if (!r) throw fail('NOT_FOUND');
  if (!canSeeReport(s, r)) throw fail('ACCESS_DENIED');
  if (mode === 'write') {
    if (s.userId === 'public' && !PUBLIC_CAN_REPORT) throw fail('LOGIN_REQUIRED');
    if (!WRITE_ROLES.includes(s.role) && !isOwner(s, r)) throw fail('ACCESS_DENIED');
    // ไม่มีสิทธิ์แก้ไข แต่สร้างรายงานได้ → ยังแนบรูป/ความเสียหาย/ส่งซ้ำของฉบับที่เพิ่งสร้างได้ 1 ชั่วโมง
    const justCreated = isOwner(s, r) && Date.now() - Date.parse(r.created_at) < 3600e3;
    if (!can(s, 'report_edit') && !(can(s, 'report_create') && justCreated)) throw fail('PERM_OFF');
    if (s.role !== 'admin' && LOCKED_STATUSES.includes(norm(r.status))) throw fail('REPORT_LOCKED');
  }
  return r;
}
export async function loadSchools(db: D1Database): Promise<any[]> {
  const { results } = await db.prepare('SELECT * FROM schools').all();
  return results.map((x: any) => ({ ...blank(x), active: x.active !== 0 && x.active !== '0' }));
}
const SCHOOLS_KEY = 'https://flood2026.internal/schools-v1';
/** ทะเบียนหน่วยงาน (2,000+ แถว) ผ่าน edge cache 5 นาที ลดการอ่าน D1 เมื่อมีผู้ใช้พร้อมกันมาก · admin อ่านสดเสมอ */
export async function schoolsFor(db: D1Database, s?: S | null, waitUntil?: (p: Promise<unknown>) => void): Promise<any[]> {
  if (s && s.role === 'admin') return loadSchools(db);
  const cache = (caches as any).default as Cache;
  const hit = await cache.match(SCHOOLS_KEY).catch(() => undefined);
  if (hit) return hit.json();
  const list = await loadSchools(db);
  const put = cache.put(SCHOOLS_KEY, new Response(JSON.stringify(list), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' } })).catch(() => {});
  if (waitUntil) waitUntil(put); else await put;
  return list;
}
export async function loadDamages(db: D1Database): Promise<any[]> {
  const { results } = await db.prepare('SELECT report_id, damage_type, total_price FROM damages').all();
  return results.map(blank);
}

export async function addNotification(
  db: D1Database, type: string, message: string, targetRole: string, targetProvince: string, relatedId: string, targetUser = ''
) {
  await db
    .prepare('INSERT INTO notifications (id, type, message, target_role, target_province, related_id, target_user, read_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), type, message.slice(0, 500), targetRole, targetProvince, relatedId, targetUser, '')
    .run();
}
