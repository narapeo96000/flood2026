/* Auth, ผู้ใช้, ทะเบียนหน่วยงาน, จังหวัด/อำเภอ, ตั้งค่า (AuthService.gs + ReportService.gs ส่วนทะเบียน) */
import { audit, hashPassword, verifyPassword } from '../lib/auth';
import { approvalMessage, linePush } from '../lib/linepush';
import { FEATURES, PERM_KEY, PERM_ROLES, type Overrides, loadOverrides, mergeOverrides, permsOf } from '../lib/perms';
import { randomToken, sha256Hex } from '../lib/util';
import { findDuplicateName, nextUnitCode } from '../lib/unitcode';
import {
  ALLOWED_ROLES, DEFAULT_PLACE_TYPE, PLACE_TYPES, PW_MIN_LENGTH, type Ctx, blank, counterAdd, counterGet, isActive,
  can, issueToken, loadSchools, schoolInScope, schoolsFor, norm, normSchoolCode, normUser, parseCoords, placeTypeOf, rateTake, requireAuth, requireRole,
  str, userView, validateSession,
} from './core';

const MAX_LOGIN_FAIL = 5;
const LOCKOUT_SEC = 15 * 60;
const PUBLIC_TOKENS_PER_HOUR = 3000;

const USER_STATUSES = ['active', 'pending', 'suspended'];

const NEED_SCHOOL = 'บทบาทสถานศึกษาต้องเลือกหน่วยงานที่สังกัด มิฉะนั้นจะไม่เห็นรายงานของหน่วยงาน';
const validatePassword = (pw: unknown) =>
  !pw || String(pw).length < PW_MIN_LENGTH ? `รหัสผ่านต้องยาวอย่างน้อย ${PW_MIN_LENGTH} ตัวอักษร` : null;

async function bumpVersion(ctx: Ctx, userId: string) {
  await ctx.db.batch([
    ctx.db.prepare("UPDATE users SET session_version = session_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").bind(userId),
    ctx.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
  ]);
}

/* ---------------- Login / Session ---------------- */

export async function login(ctx: Ctx, username: unknown, password: unknown) {
  const uname = normUser(username);
  const generic = { success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  if (!uname || !password) return generic;
  const failKey = 'fail:' + uname;
  if ((await counterGet(ctx.db, failKey)) >= MAX_LOGIN_FAIL) {
    return { success: false, message: 'เข้าสู่ระบบผิดหลายครั้ง กรุณาลองใหม่ใน 15 นาที' };
  }
  if (!(await rateTake(ctx.db, 'login_ip:' + (await sha256Hex(ctx.ip)).slice(0, 16), 1, 30, 600))) {
    return { success: false, message: 'พยายามเข้าสู่ระบบบ่อยเกินไป กรุณาลองใหม่ภายหลัง' };
  }
  const row = await ctx.db.prepare('SELECT * FROM users WHERE lower(username) = ?').bind(uname).first<any>();
  const v = row ? await verifyPassword(String(password), row.password_hash) : { ok: false, legacy: false };
  if (!row || !v.ok || row.status !== 'active') {
    await counterAdd(ctx.db, failKey, LOCKOUT_SEC);
    return generic;
  }
  if (v.legacy) {
    await ctx.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(String(password)), row.id).run();
  }
  await ctx.db.prepare('DELETE FROM counters WHERE key = ?').bind(failKey).run();
  const token = await issueToken(ctx.db, row.id, Number(row.session_version), null);
  ctx.setCookie?.(token);
  ctx.actor = { userId: row.id, username: row.username, role: row.role };
  return {
    success: true,
    token,
    user: {
      id: row.id, username: row.username, fullname: row.fullname || row.username, role: row.role,
      province: row.province || '', district: row.district || '', school_id: row.school_id || '', affiliation_id: row.affiliation_id || '',
      perms: permsOf(row.role, await loadOverrides(ctx.db)),
    },
  };
}

export async function logout(ctx: Ctx, token: unknown) {
  const t = norm(token);
  if (t && t.length <= 100) await ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(t)).run();
  if (ctx.cookieToken) {
    await ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(ctx.cookieToken)).run();
    ctx.setCookie?.(null);
  }
  return { success: true };
}

/** ล็อกอินไว้แล้วจากหน้าเจ้าหน้าที่หรือ LINE (cookie) → คืน token ให้หน้าระบบรายงานใช้ต่อ */
export async function cookieSession(ctx: Ctx) {
  const s = ctx.cookieToken ? await validateSession(ctx, ctx.cookieToken) : null;
  if (!s || s.userId === 'public') return { valid: false };
  return { valid: true, token: ctx.cookieToken, user: userView(s) };
}

export async function checkSession(ctx: Ctx, token: unknown) {
  const s = await validateSession(ctx, token);
  if (!s) return { valid: false };
  return { valid: true, user: userView(s) };
}

export async function getPublicToken(ctx: Ctx) {
  if (!(await rateTake(ctx.db, 'pub_tokens:' + new Date().toISOString().slice(0, 13), 1, PUBLIC_TOKENS_PER_HOUR, 3700))) {
    throw new Error('ระบบมีผู้ใช้งานจำนวนมาก กรุณาลองใหม่อีกครั้งในภายหลัง');
  }
  const pid = randomToken(12).slice(0, 16);
  const token = await issueToken(ctx.db, null, 0, pid);
  return {
    token,
    user: { id: 'public', username: 'public', fullname: 'ผู้รายงาน (ทั่วไป)', role: 'reporter', province: '', district: '', school_id: '', pid, perms: permsOf('public', await loadOverrides(ctx.db)) },
  };
}

export async function changePassword(ctx: Ctx, token: unknown, oldPassword: unknown, newPassword: unknown) {
  const s = await requireAuth(ctx, token);
  if (s.userId === 'public') return { success: false, message: 'ไม่สามารถเปลี่ยนรหัสผ่านได้' };
  const err = validatePassword(newPassword);
  if (err) return { success: false, message: err };
  const row = await ctx.db.prepare('SELECT password_hash, session_version FROM users WHERE id = ?').bind(s.userId).first<any>();
  if (!row) return { success: false, message: 'ไม่พบผู้ใช้' };
  if (!(await verifyPassword(String(oldPassword || ''), row.password_hash)).ok) return { success: false, message: 'รหัสผ่านเดิมไม่ถูกต้อง' };
  await ctx.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(String(newPassword)), s.userId).run();
  await bumpVersion(ctx, s.userId); // ออกจากระบบทุกเครื่อง
  const newTok = await issueToken(ctx.db, s.userId, Number(row.session_version) + 1, null);
  ctx.setCookie?.(newTok);
  return { success: true, token: newTok };
}

/* ---------------- ผู้ใช้ (admin) ---------------- */

function userOut(u: any) {
  const o: any = blank(u);
  delete o.password_hash;
  delete o.session_version;
  delete o.line_user_id;
  o.line_linked = !!u.line_user_id;
  o.active = u.status === 'active';
  return o;
}

export async function getUsers(ctx: Ctx, token: unknown) {
  await requireRole(ctx, token, ['admin']);
  const { results } = await ctx.db.prepare("SELECT * FROM users ORDER BY (status = 'pending') DESC, created_at").all();
  return results.map(userOut);
}

export async function addUser(ctx: Ctx, token: unknown, data: any) {
  const admin = await requireRole(ctx, token, ['admin']);
  data = data || {};
  const uname = normUser(data.username);
  if (!uname) return { success: false, message: 'กรุณาระบุชื่อผู้ใช้' };
  if (!/^[a-z0-9._@-]{3,64}$/.test(uname)) return { success: false, message: 'ชื่อผู้ใช้ใช้ได้เฉพาะ a-z 0-9 . _ - @ (3–64 ตัว)' };
  if (!norm(data.fullname)) return { success: false, message: 'กรุณาระบุชื่อ-นามสกุล' };
  if (!ALLOWED_ROLES.includes(data.role)) return { success: false, message: 'บทบาทไม่ถูกต้อง' };
  const err = validatePassword(data.password);
  if (err) return { success: false, message: err };
  const dup = await ctx.db.prepare('SELECT 1 FROM users WHERE lower(username) = ?').bind(uname).first();
  if (dup) return { success: false, message: 'ชื่อผู้ใช้นี้มีอยู่แล้ว' };
  const schoolId = (await schoolRef(ctx, data.school_id)) || null;
  if (data.role === 'school' && !schoolId) return { success: false, message: NEED_SCHOOL };
  const id = crypto.randomUUID();
  await ctx.db
    .prepare(
      `INSERT INTO users (id, username, password_hash, fullname, role, province, district, school_id, affiliation_id, email, phone, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      id, uname, await hashPassword(String(data.password)), str(data.fullname, 200), data.role, str(data.province, 100) || null,
      str(data.district, 100) || null, schoolId, (await affRef(ctx, data.affiliation_id)) || null,
      str(data.email, 200) || null, str(data.phone, 20) || null, data.active === undefined || isActive(data.active) ? 'active' : 'suspended'
    )
    .run();
  await audit(ctx.db, admin.userId, 'user_add', id, { role: data.role });
  return { success: true, id };
}

async function schoolRef(ctx: Ctx, v: unknown) {
  const id = norm(v);
  if (!id) return '';
  return (await ctx.db.prepare('SELECT id FROM schools WHERE id = ?').bind(id).first()) ? id : '';
}
async function affRef(ctx: Ctx, v: unknown) {
  const id = norm(v);
  if (!id) return '';
  return (await ctx.db.prepare('SELECT id FROM affiliations WHERE id = ?').bind(id).first()) ? id : '';
}

export async function updateUser(ctx: Ctx, token: unknown, userId: unknown, data: any) {
  const admin = await requireRole(ctx, token, ['admin']);
  data = data || {};
  const id = norm(userId);
  if (data.role !== undefined && !ALLOWED_ROLES.includes(data.role)) return { success: false, message: 'บทบาทไม่ถูกต้อง' };
  if (data.password) {
    const err = validatePassword(data.password);
    if (err) return { success: false, message: err };
  }
  const deactivating = (data.status !== undefined && data.status !== 'active') || (data.status === undefined && data.active !== undefined && !isActive(data.active));
  if (id === admin.userId && ((data.role && data.role !== 'admin') || deactivating)) {
    return { success: false, message: 'ไม่สามารถลดสิทธิ์หรือปิดบัญชีของตนเองได้' };
  }
  const row = await ctx.db.prepare('SELECT id, status, role, school_id, line_user_id FROM users WHERE id = ?').bind(id).first<any>();
  if (!row) return { success: false, message: 'ไม่พบผู้ใช้' };
  const schoolId = data.school_id !== undefined ? (await schoolRef(ctx, data.school_id)) || null : row.school_id;
  if ((data.role ?? row.role) === 'school' && !schoolId && !deactivating) return { success: false, message: NEED_SCHOOL };

  const sets: string[] = [];
  const vals: unknown[] = [];
  const put = (col: string, v: unknown) => { sets.push(col + ' = ?'); vals.push(v); };
  if (data.fullname !== undefined) put('fullname', str(data.fullname, 200));
  if (data.role !== undefined) put('role', data.role);
  if (data.province !== undefined) put('province', str(data.province, 100) || null);
  if (data.district !== undefined) put('district', str(data.district, 100) || null);
  if (data.school_id !== undefined) put('school_id', schoolId);
  if (data.affiliation_id !== undefined) put('affiliation_id', (await affRef(ctx, data.affiliation_id)) || null);
  if (data.email !== undefined) put('email', str(data.email, 200) || null);
  if (data.phone !== undefined) put('phone', str(data.phone, 20) || null);
  if (USER_STATUSES.includes(data.status)) put('status', data.status);
  else if (data.active !== undefined) put('status', isActive(data.active) ? 'active' : 'suspended');
  if (data.password) put('password_hash', await hashPassword(String(data.password)));
  if (sets.length) await ctx.db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
  await bumpVersion(ctx, id); // ให้ผู้ใช้ล็อกอินใหม่เพื่อรับสิทธิ์ล่าสุด
  if (sets.length) await audit(ctx.db, admin.userId, 'user_update', id, { fields: sets.map((x) => x.split(' ')[0]) });
  // คำขอลงทะเบียนที่เพิ่งอนุมัติ/ไม่อนุมัติ → แจ้งทาง LINE (ถ้าตั้งค่า OA ไว้)
  const newStatus = USER_STATUSES.includes(data.status) ? data.status : data.active !== undefined ? (isActive(data.active) ? 'active' : 'suspended') : row.status;
  if (row.status === 'pending' && newStatus !== 'pending' && row.line_user_id) {
    ctx.waitUntil(linePush(ctx.env, row.line_user_id, approvalMessage(ctx.env.APP_NAME, ctx.origin, newStatus === 'active', data.role || row.role)));
  }
  return { success: true };
}

export async function deleteUser(ctx: Ctx, token: unknown, userId: unknown) {
  const admin = await requireRole(ctx, token, ['admin']);
  const id = norm(userId);
  if (id === admin.userId) return { success: false, message: 'ไม่สามารถลบบัญชีของตนเองได้' };
  const r = await ctx.db.batch([
    ctx.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
    ctx.db.prepare('UPDATE push_subscriptions SET user_id = NULL WHERE user_id = ?').bind(id),
    ctx.db.prepare('DELETE FROM users WHERE id = ?').bind(id),
  ]);
  if (!r[2].meta.changes) return { success: false, message: 'ไม่พบผู้ใช้' };
  await audit(ctx.db, admin.userId, 'user_delete', id);
  return { success: true };
}

/* ---------------- ทะเบียนหน่วยงาน ---------------- */

const OUT_OF_AREA = 'จัดการได้เฉพาะหน่วยงานในพื้นที่/สังกัดที่รับผิดชอบ';
const SCHOOL_PUBLIC_FIELDS = ['id', 'school_code', 'name', 'province', 'district', 'lat', 'lng', 'active', 'place_type', 'affiliation_id'];

export async function getSchools(ctx: Ctx, token: unknown) {
  const s = await requireAuth(ctx, token);
  const edit = can(s, 'schools_edit');   // ผู้จัดการทะเบียนอ่านสด และเห็นข้อมูลครบเฉพาะหน่วยงานในความรับผิดชอบ
  const all = (await (edit ? loadSchools(ctx.db) : schoolsFor(ctx.db, s, ctx.waitUntil))).map((x) => ({ ...x, place_type: placeTypeOf(x) }));
  if (s.role === 'admin') return all;
  return all
    .filter((x) => x.active || (edit && schoolInScope(s, x)))
    .map((x) => {
      if (edit && schoolInScope(s, x)) return { ...x, editable: true };
      const o: any = {};
      for (const k of SCHOOL_PUBLIC_FIELDS) o[k] = x[k];
      return o;
    });
}

function sanitizeSchool(data: any, partial: boolean): { values?: Record<string, any>; error?: string } {
  data = data || {};
  const out: Record<string, any> = {};
  const has = (k: string) => !partial || data[k] !== undefined;
  if (has('name')) out.name = str(data.name, 200);
  if (has('province')) out.province = str(data.province, 100);
  if (has('district')) out.district = str(data.district, 100);
  if (has('address')) out.address = str(data.address, 500);
  if (has('contact')) out.contact = str(data.contact, 200);
  if (has('place_type')) {
    const pt = norm(data.place_type) || DEFAULT_PLACE_TYPE;
    if (!PLACE_TYPES.includes(pt)) return { error: 'ประเภทหน่วยงานไม่ถูกต้อง' };
    out.place_type = pt;
  }
  if (data.active !== undefined && data.active !== '') out.active = isActive(data.active) ? 1 : 0;
  if (has('school_code')) out.school_code = normSchoolCode(data.school_code) || null;
  if (data.affiliation_id !== undefined) out.affiliation_id = norm(data.affiliation_id) || null;
  if (has('lat') || has('lng')) {
    const c = parseCoords(data.lat, data.lng);
    if (c.error) return { error: c.error };
    out.lat = c.empty ? null : c.lat;
    out.lng = c.empty ? null : c.lng;
  }
  return { values: out };
}

async function schoolCodeTaken(ctx: Ctx, code: string | null, exceptId = '') {
  if (!code) return false;
  return !!(await ctx.db.prepare('SELECT 1 FROM schools WHERE school_code = ? AND id <> ?').bind(code, exceptId).first());
}

export async function addSchool(ctx: Ctx, token: unknown, data: any) {
  const s = await requireAuth(ctx, token);
  const c = sanitizeSchool(data, false);
  if (c.error) return { success: false, message: c.error };
  const v = c.values!;
  if (!v.name) return { success: false, message: 'กรุณาระบุชื่อหน่วยงาน' };
  if (await schoolCodeTaken(ctx, v.school_code)) return { success: false, message: 'รหัสหน่วยงานนี้มีอยู่แล้ว' };
  if (v.affiliation_id && !(await affRef(ctx, v.affiliation_id))) v.affiliation_id = null;
  if (s.role === 'affiliation') v.affiliation_id = s.affiliation_id;
  if (!schoolInScope(s, v)) return { success: false, message: OUT_OF_AREA };
  v.id = crypto.randomUUID();
  if (v.active === undefined) v.active = 1;
  if (!v.school_code) v.school_code = await nextUnitCode(ctx.db, v.place_type || DEFAULT_PLACE_TYPE);   // ไม่มีรหัส → สร้างให้อัตโนมัติ
  const cols = Object.keys(v);
  await ctx.db.prepare(`INSERT INTO schools (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((k) => v[k])).run();
  return { success: true, id: v.id, school_code: v.school_code };
}

const UNIT_ROLES = ['admin', 'affiliation', 'province', 'district', 'school', 'reporter'] as const;

/** ตรวจรหัส/ชื่อหน่วยงานซ้ำ (ใช้ในฟอร์มรายงาน) — ไม่พบซ้ำ = ใช้งานได้ */
export async function checkUnit(ctx: Ctx, token: unknown, data: any) {
  const s0 = await requireRole(ctx, token, [...UNIT_ROLES]);
  if (s0.userId === 'public') return { code: { taken: false }, name: { taken: false }, nextCode: '' };
  data = data || {};
  const pt = PLACE_TYPES.includes(norm(data.place_type)) ? norm(data.place_type) : DEFAULT_PLACE_TYPE;
  const exceptId = norm(data.exceptId);
  const code = normSchoolCode(data.school_code);
  const name = str(data.name, 200);
  const out: any = { code: { taken: false }, name: { taken: false }, nextCode: await nextUnitCode(ctx.db, pt) };
  if (code) {
    const r = await ctx.db.prepare('SELECT id, name, place_type FROM schools WHERE school_code = ? AND id <> ?').bind(code, exceptId).first<any>();
    if (r) out.code = { taken: true, by: { id: r.id, name: r.name, place_type: r.place_type } };
  }
  if (name) {
    const r = await findDuplicateName(ctx.db, pt, name, str(data.district, 100), exceptId);
    if (r) out.name = { taken: true, by: { id: r.id, name: r.name, school_code: r.school_code, district: r.district } };
  }
  return out;
}

/** เพิ่ม/แก้ไขหน่วยงานจากฟอร์มรายงาน: เพิ่มได้ทุกบัญชีที่ล็อกอิน · แก้ได้เฉพาะ admin, ผู้ที่เพิ่มเอง หรือบัญชีที่ผูกกับหน่วยงานนั้น */
export async function saveUnit(ctx: Ctx, token: unknown, data: any) {
  const s = await requireRole(ctx, token, [...UNIT_ROLES]);
  if (s.userId === 'public') return { success: false, message: 'ผู้รายงานทั่วไปเพิ่มหน่วยงานในทะเบียนไม่ได้ — กรุณาเข้าสู่ระบบเจ้าหน้าที่' };
  data = data || {};
  const id = norm(data.id);
  const cur = id ? await ctx.db.prepare('SELECT * FROM schools WHERE id = ?').bind(id).first<any>() : null;
  if (id && !cur) return { success: false, message: 'ไม่พบหน่วยงานในทะเบียน' };
  if (cur && s.role !== 'admin' && cur.created_by !== s.userId && String(s.school_id || '') !== id) {
    return { success: false, message: 'ไม่มีสิทธิ์แก้ไขหน่วยงานนี้ในทะเบียน — แจ้งผู้ดูแลระบบ หรือเพิ่มเป็นหน่วยงานใหม่' };
  }
  const c = sanitizeSchool({ ...data, active: undefined }, !!cur);
  if (c.error) return { success: false, message: c.error };
  const v = c.values!;
  const name = v.name ?? cur?.name;
  if (!name) return { success: false, message: 'กรุณาระบุชื่อหน่วยงาน' };
  const pt = v.place_type ?? (cur ? placeTypeOf(cur) : DEFAULT_PLACE_TYPE);
  const district = v.district ?? cur?.district ?? '';
  if (v.school_code && (await schoolCodeTaken(ctx, v.school_code, id))) return { success: false, message: 'รหัสหน่วยงานนี้ถูกใช้กับหน่วยงานอื่นแล้ว' };
  const dup = await findDuplicateName(ctx.db, pt, name, district, id);
  if (dup) return { success: false, message: 'มีชื่อหน่วยงานนี้ในอำเภอเดียวกันแล้ว', duplicate: { id: dup.id, name: dup.name, school_code: dup.school_code } };
  if (v.affiliation_id && !(await affRef(ctx, v.affiliation_id))) v.affiliation_id = null;
  if (cur) {
    const cols = Object.keys(v);
    if (cols.length) await ctx.db.prepare(`UPDATE schools SET ${cols.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...cols.map((k) => v[k]), id).run();
    await audit(ctx.db, s.userId, 'unit_update', id, { fields: cols });
    const row = await ctx.db.prepare('SELECT * FROM schools WHERE id = ?').bind(id).first<any>();
    return { success: true, unit: blank(row) };
  }
  v.id = crypto.randomUUID();
  v.active = 1;
  v.source = 'report';
  v.created_by = s.userId;
  v.province = v.province || ctx.env.DEFAULT_PROVINCE;
  if (!v.school_code) v.school_code = await nextUnitCode(ctx.db, pt);
  const cols = Object.keys(v);
  await ctx.db.prepare(`INSERT INTO schools (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((k) => v[k])).run();
  await audit(ctx.db, s.userId, 'unit_add', v.id, { name: v.name, place_type: pt });
  return { success: true, unit: { ...v, active: true } };
}

export async function updateSchool(ctx: Ctx, token: unknown, schoolId: unknown, data: any) {
  const s = await requireAuth(ctx, token);
  const id = norm(schoolId);
  const c = sanitizeSchool(data, true);
  if (c.error) return { success: false, message: c.error };
  const v = c.values!;
  if (v.school_code !== undefined && (await schoolCodeTaken(ctx, v.school_code, id))) {
    return { success: false, message: 'รหัสหน่วยงานนี้ถูกใช้กับหน่วยงานอื่นแล้ว' };
  }
  if (v.affiliation_id && !(await affRef(ctx, v.affiliation_id))) v.affiliation_id = null;
  if (s.role !== 'admin') {   // ทั้งค่าเดิมและค่าใหม่ต้องอยู่ในความรับผิดชอบ
    const cur = await ctx.db.prepare('SELECT * FROM schools WHERE id = ?').bind(id).first<any>();
    if (!cur) return { success: false, message: 'ไม่พบหน่วยงาน' };
    if (!schoolInScope(s, cur) || !schoolInScope(s, { ...cur, ...v })) return { success: false, message: OUT_OF_AREA };
  }
  const cols = Object.keys(v);
  if (!cols.length) return { success: true };
  const r = await ctx.db.prepare(`UPDATE schools SET ${cols.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...cols.map((k) => v[k]), id).run();
  if (!r.meta.changes) return { success: false, message: 'ไม่พบหน่วยงาน' };
  return { success: true };
}

export async function deleteSchool(ctx: Ctx, token: unknown, schoolId: unknown) {
  await requireRole(ctx, token, ['admin']);
  const id = norm(schoolId);
  // รายงาน/ผู้ใช้ที่อ้างถึงหน่วยงานนี้: ปลดการอ้างอิง (รายงานยังเก็บชื่อและรหัสไว้)
  const r = await ctx.db.batch([
    ctx.db.prepare('UPDATE reports SET school_id = NULL WHERE school_id = ?').bind(id),
    ctx.db.prepare('UPDATE users SET school_id = NULL WHERE school_id = ?').bind(id),
    ctx.db.prepare('UPDATE school_status SET school_id = NULL WHERE school_id = ?').bind(id),
    ctx.db.prepare('DELETE FROM schools WHERE id = ?').bind(id),
  ]);
  if (!r[3].meta.changes) return { success: false, message: 'ไม่พบหน่วยงาน' };
  return { success: true };
}

/* ---------------- จังหวัด / อำเภอ ---------------- */

export async function getProvinces(ctx: Ctx, token: unknown) {
  await requireAuth(ctx, token);
  const { results } = await ctx.db.prepare('SELECT id, name, region FROM provinces ORDER BY name').all();
  return results.map(blank);
}

export async function addProvince(ctx: Ctx, token: unknown, data: any) {
  await requireRole(ctx, token, ['admin']);
  const name = str((data || {}).name, 100);
  if (!name) return { success: false, message: 'กรุณาระบุชื่อจังหวัด' };
  if (await ctx.db.prepare('SELECT 1 FROM provinces WHERE name = ?').bind(name).first()) return { success: false, message: 'มีจังหวัดนี้อยู่แล้ว' };
  await ctx.db.prepare('INSERT INTO provinces (id, name, region) VALUES (?, ?, ?)').bind(crypto.randomUUID(), name, str(data.region, 50) || null).run();
  return { success: true };
}

export async function updateProvince(ctx: Ctx, token: unknown, id: unknown, data: any) {
  await requireRole(ctx, token, ['admin']);
  data = data || {};
  const row = await ctx.db.prepare('SELECT * FROM provinces WHERE id = ?').bind(norm(id)).first<any>();
  if (!row) return { success: false, message: 'ไม่พบจังหวัด' };
  const name = data.name !== undefined ? str(data.name, 100) : row.name;
  const region = data.region !== undefined ? str(data.region, 50) : row.region;
  if (!name) return { success: false, message: 'กรุณาระบุชื่อจังหวัด' };
  await ctx.db.prepare('UPDATE provinces SET name = ?, region = ? WHERE id = ?').bind(name, region, row.id).run();
  return { success: true };
}

export async function deleteProvince(ctx: Ctx, token: unknown, id: unknown) {
  await requireRole(ctx, token, ['admin']);
  if (await ctx.db.prepare('SELECT 1 FROM districts WHERE province_id = ?').bind(norm(id)).first()) {
    return { success: false, message: 'ลบไม่ได้ เพราะยังมีอำเภอในจังหวัดนี้ กรุณาลบอำเภอก่อน' };
  }
  const r = await ctx.db.prepare('DELETE FROM provinces WHERE id = ?').bind(norm(id)).run();
  if (!r.meta.changes) return { success: false, message: 'ไม่พบจังหวัด' };
  return { success: true };
}

export async function getDistricts(ctx: Ctx, token: unknown, provinceId?: unknown) {
  await requireAuth(ctx, token);
  const p = norm(provinceId);
  const q = p
    ? ctx.db.prepare('SELECT id, province_id, name FROM districts WHERE province_id = ? ORDER BY id').bind(p)
    : ctx.db.prepare('SELECT id, province_id, name FROM districts ORDER BY id');
  return (await q.all()).results.map(blank);
}

export async function addDistrict(ctx: Ctx, token: unknown, data: any) {
  await requireRole(ctx, token, ['admin']);
  data = data || {};
  const name = str(data.name, 100);
  const pid = norm(data.province_id);
  if (!name || !pid) return { success: false, message: 'ข้อมูลไม่ครบ' };
  if (!(await ctx.db.prepare('SELECT 1 FROM provinces WHERE id = ?').bind(pid).first())) return { success: false, message: 'ไม่พบจังหวัด' };
  if (await ctx.db.prepare('SELECT 1 FROM districts WHERE province_id = ? AND name = ?').bind(pid, name).first()) {
    return { success: false, message: 'มีอำเภอนี้อยู่แล้ว' };
  }
  await ctx.db.prepare('INSERT INTO districts (id, province_id, name) VALUES (?, ?, ?)').bind(crypto.randomUUID(), pid, name).run();
  return { success: true };
}

export async function updateDistrict(ctx: Ctx, token: unknown, id: unknown, data: any) {
  await requireRole(ctx, token, ['admin']);
  data = data || {};
  const row = await ctx.db.prepare('SELECT * FROM districts WHERE id = ?').bind(norm(id)).first<any>();
  if (!row) return { success: false, message: 'ไม่พบอำเภอ' };
  const pid = data.province_id !== undefined ? norm(data.province_id) : row.province_id;
  const name = data.name !== undefined ? str(data.name, 100) : row.name;
  await ctx.db.prepare('UPDATE districts SET province_id = ?, name = ? WHERE id = ?').bind(pid, name, row.id).run();
  return { success: true };
}

export async function deleteDistrict(ctx: Ctx, token: unknown, id: unknown) {
  await requireRole(ctx, token, ['admin']);
  const r = await ctx.db.prepare('DELETE FROM districts WHERE id = ?').bind(norm(id)).run();
  if (!r.meta.changes) return { success: false, message: 'ไม่พบอำเภอ' };
  return { success: true };
}

/* ---------------- สังกัด / ตั้งค่า ---------------- */

export async function getAffiliations(ctx: Ctx, token: unknown) {
  await requireAuth(ctx, token);
  const { results } = await ctx.db.prepare('SELECT id, name, short_name, province FROM affiliations ORDER BY sort_order, id').all();
  return results.map(blank);
}

/** เพิ่มสังกัดเอง (ตัวเลือก "อื่นๆ (ระบุ)") — ชื่อซ้ำคืนรายการเดิม */
export async function addAffiliation(ctx: Ctx, token: unknown, name: unknown) {
  const s = await requireRole(ctx, token, ['admin']);
  const n = str(name, 80).replace(/\s+/g, ' ').trim();
  if (n.length < 2) return { success: false, message: 'กรุณาระบุชื่อสังกัด' };
  const dup = await ctx.db.prepare('SELECT id, name, short_name, province FROM affiliations WHERE name = ?1 OR id = ?1 OR short_name = ?1').bind(n).first<any>();
  if (dup) return { success: true, affiliation: blank(dup) };
  await ctx.db.prepare('INSERT INTO affiliations (id, name, sort_order) VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM affiliations))').bind(n, n).run();
  await audit(ctx.db, s.userId, 'affiliation_add', n);
  return { success: true, affiliation: { id: n, name: n, short_name: '', province: '' } };
}

// คีย์ที่ระบบใช้ภายใน แก้จากหน้านี้ไม่ได้
const INTERNAL_SETTINGS = ['schema_version', PERM_KEY];

/* ---------------- สิทธิ์การใช้งานตามบทบาท (admin) ---------------- */
function permissionsView(over: Overrides) {
  return {
    features: FEATURES.map(({ on, ...f }) => f),
    roles: PERM_ROLES,
    levels: Object.fromEntries(PERM_ROLES.map((r) => [r, permsOf(r, over)])),
    defaults: Object.fromEntries(PERM_ROLES.map((r) => [r, permsOf(r, {})])),
  };
}
export async function getPermissions(ctx: Ctx, token: unknown) {
  await requireRole(ctx, token, ['admin']);
  return permissionsView(await loadOverrides(ctx.db));
}
/** changes = { บทบาท: { สิทธิ์: 0|1|2 } } เฉพาะที่เปลี่ยน · มีผลทันทีกับทุกคำขอถัดไป */
export async function savePermissions(ctx: Ctx, token: unknown, changes: any) {
  const s = await requireRole(ctx, token, ['admin']);
  if (!changes || typeof changes !== 'object') return { success: false, message: 'ข้อมูลไม่ถูกต้อง' };
  const next = mergeOverrides(await loadOverrides(ctx.db), changes);
  await ctx.db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(PERM_KEY, JSON.stringify(next))
    .run();
  await audit(ctx.db, s.userId, 'permissions', 'roles', changes);
  return { success: true, ...permissionsView(next) };
}

export async function getSettings(ctx: Ctx, token: unknown) {
  await requireRole(ctx, token, ['admin']);
  const { results } = await ctx.db.prepare('SELECT key, value FROM settings ORDER BY key').all();
  return results.map(blank);
}

export async function saveSetting(ctx: Ctx, token: unknown, key: unknown, value: unknown) {
  await requireRole(ctx, token, ['admin']);
  const k = norm(key).slice(0, 100);
  if (!k) return { success: false, message: 'ไม่ระบุชื่อการตั้งค่า' };
  if (INTERNAL_SETTINGS.includes(k)) return { success: false, message: 'การตั้งค่านี้แก้ไขไม่ได้' };
  await ctx.db
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(k, str(value, 5000))
    .run();
  return { success: true };
}
