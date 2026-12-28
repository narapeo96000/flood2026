import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { audit, createSession, destroySession, hashPassword, readSession, requirePerm, requireRole, STAFF_ROLES, type Session, verifyPassword } from '../lib/auth';
import { enqueuePush, processPushJobs, sosDeviceCount } from '../lib/push';
import { approvalMessage, linePush } from '../lib/linepush';
import { possibleDistricts, refreshSources } from '../lib/sources';
import { logUsage } from '../lib/usage';
import { clientIp, newId, num, rateLimit, sha256Hex, str } from '../lib/util';

/* ---------- เข้าสู่ระบบ ---------- */
export const authRoutes = new Hono<AppEnv>();

authRoutes.post('/login', async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const username = str(b.username, 64).toLowerCase();
  const password = String(b.password ?? '');
  const ipKey = (await sha256Hex(clientIp(c.req.raw))).slice(0, 16);
  if (!(await rateLimit(c.env.KV, 'login:' + ipKey, 20, 900)) || !(await rateLimit(c.env.KV, 'loginu:' + username, 10, 900))) {
    return c.json({ error: 'locked', message: 'พยายามเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ 15 นาที' }, 429);
  }
  const u = await c.env.DB.prepare('SELECT * FROM users WHERE lower(username) = ?').bind(username).first<any>();
  const v = u ? await verifyPassword(password, u.password_hash) : { ok: false, legacy: false };
  if (!u || !v.ok) return c.json({ error: 'invalid', message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }, 401);
  if (u.status !== 'active') {
    return c.json({ error: 'inactive', message: u.status === 'pending' ? 'บัญชีรอการอนุมัติ' : 'บัญชีถูกระงับ' }, 403);
  }
  if (v.legacy) {
    await c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(password), u.id).run();
  }
  const { token, ...s } = await createSession(c, u);
  await audit(c.env.DB, u.id, 'login', u.id);
  c.executionCtx.waitUntil(logUsage(c.env.DB, { actor: { userId: u.id, username: u.username, role: u.role }, action: 'login', ip: clientIp(c.req.raw), ua: c.req.header('user-agent') || '' }));
  return c.json({ ok: true, user: s, token });
});

authRoutes.post('/logout', async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

authRoutes.get('/me', async (c) => {
  const s = await readSession(c);
  return s ? c.json({ user: s }) : c.json({ user: null }, 401);
});

authRoutes.post('/password', requireRole(), async (c) => {
  const s = c.get('session');
  const b = await c.req.json<any>().catch(() => ({}));
  const next = String(b.new_password ?? '');
  if (next.length < 10) return c.json({ error: 'weak', message: 'รหัสผ่านใหม่ต้องยาวอย่างน้อย 10 ตัวอักษร' }, 400);
  const u = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(s.uid).first<any>();
  if (!u || !(await verifyPassword(String(b.old_password ?? ''), u.password_hash)).ok) {
    return c.json({ error: 'invalid', message: 'รหัสผ่านเดิมไม่ถูกต้อง' }, 400);
  }
  // เปลี่ยนรหัสแล้วเพิกถอน session อื่นทั้งหมด
  await c.env.DB.prepare(
    "UPDATE users SET password_hash = ?, session_version = session_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
  )
    .bind(await hashPassword(next), s.uid)
    .run();
  await audit(c.env.DB, s.uid, 'change_password', s.uid);
  await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(s.uid).run();
  const fresh = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(s.uid).first<any>();
  const { token } = await createSession(c, fresh);
  return c.json({ ok: true, token });
});

/* ---------- ส่วนเจ้าหน้าที่ ---------- */
export const adminRoutes = new Hono<AppEnv>();
adminRoutes.use('*', requireRole(STAFF_ROLES));

const ADMIN_ONLY = requireRole(['admin']);
const CAN_ALERT = requirePerm('alert_send');
const CAN_SHELTER = requirePerm('shelter_edit');
const CAN_HOTLINE = requirePerm('hotline_edit');

/* บันทึกการใช้งาน (เฉพาะ admin): ?user=ชื่อผู้ใช้/LINE ID &action= &from=YYYY-MM-DD &to= &limit= &format=csv */
adminRoutes.get('/usage-log', ADMIN_ONLY, async (c) => {
  const q = c.req.query();
  const w: string[] = [], p: unknown[] = [];
  if (q.user) { w.push('(username = ? OR user_id = ? OR line_user_id = ?)'); p.push(q.user, q.user, q.user); }
  if (q.action) { w.push('action = ?'); p.push(q.action.slice(0, 60)); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.from || '')) { w.push('at >= ?'); p.push(q.from); }
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.to || '')) { w.push('at < date(?, \'+1 day\')'); p.push(q.to); }
  const limit = Math.min(Math.max(Number(q.limit) || 200, 1), q.format === 'csv' ? 20000 : 1000);
  const { results } = await c.env.DB
    .prepare(`SELECT at, user_id, username, role, line_user_id, line_name, auth_via, action, detail, ok, ip, ua FROM usage_log ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT ${limit}`)
    .bind(...p).all<any>();
  if (q.format === 'csv') {
    const cols = ['at', 'username', 'role', 'line_user_id', 'line_name', 'auth_via', 'action', 'detail', 'ok', 'ip', 'ua'];
    const esc = (v: unknown) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const body = '\uFEFF' + [cols.join(','), ...results.map((r) => cols.map((k) => esc(r[k])).join(','))].join('\r\n');
    return new Response(body, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="usage-log.csv"', 'Cache-Control': 'no-store' } });
  }
  return c.json({ rows: results });
});

/* SOS */
/** เจ้าหน้าที่อำเภอเห็น/ดำเนินการเฉพาะคำขอในอำเภอตน รวมพื้นที่รอยต่อและคำขอที่ไม่ทราบอำเภอ */
function inSosArea(s: Session, r: any) {
  if (s.role !== 'district' || !s.district || !r.district || r.district === s.district) return true;
  return r.lat != null && r.lng != null && possibleDistricts(r.lat, r.lng).includes(s.district);
}

adminRoutes.get('/sos', requirePerm('sos_view'), async (c) => {
  const s = c.get('session');
  const status = c.req.query('status') || 'open';
  const where =
    status === 'open' ? "status IN ('new','acknowledged')" : status === 'all' ? '1=1' : 'status = ?';
  const binds: unknown[] = status === 'open' || status === 'all' ? [] : [status];
  const sql = `SELECT * FROM sos_requests WHERE ${where} ORDER BY created_at DESC LIMIT 500`;
  const { results } = await c.env.DB.prepare(sql).bind(...binds).all<any>();
  return c.json({
    devices: await sosDeviceCount(c.env.DB),
    sos: results.filter((r) => inSosArea(s, r)).map(({ ip_hash, ...r }) => ({ ...r, needs: JSON.parse(r.needs || '[]') })),
  });
});

adminRoutes.patch('/sos/:id', requirePerm('sos_handle'), async (c) => {
  const s = c.get('session');
  const b = await c.req.json<any>().catch(() => ({}));
  const status = str(b.status, 20);
  if (!['new', 'acknowledged', 'resolved', 'invalid'].includes(status)) return c.json({ error: 'invalid_status' }, 400);
  const id = c.req.param('id');
  const cur = await c.env.DB.prepare('SELECT district, lat, lng FROM sos_requests WHERE id = ?').bind(id).first<any>();
  if (!cur) return c.json({ error: 'not_found', message: 'ไม่พบคำขอนี้' }, 404);
  if (!inSosArea(s, cur)) return c.json({ error: 'forbidden', message: 'คำขอนี้อยู่นอกพื้นที่รับผิดชอบของท่าน' }, 403);
  await c.env.DB.prepare(
    "UPDATE sos_requests SET status = ?, handled_by = ?, handled_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
  )
    .bind(status, s.fullname, id)
    .run();
  await audit(c.env.DB, s.uid, 'sos_status', id, { status, note: str(b.note, 300) });
  return c.json({ ok: true });
});

/* ประกาศเตือนภัย */
adminRoutes.get('/alerts', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM alerts ORDER BY created_at DESC LIMIT 100').all<any>();
  return c.json({ alerts: results.map((a) => ({ ...a, districts: JSON.parse(a.districts || '[]') })) });
});

adminRoutes.post('/alerts', CAN_ALERT, async (c) => {
  const s = c.get('session');
  const b = await c.req.json<any>().catch(() => ({}));
  const level = str(b.level, 20);
  const title = str(b.title, 120);
  const message = str(b.message, 1000);
  if (!['info', 'watch', 'warning', 'severe'].includes(level) || !title) {
    return c.json({ error: 'invalid', message: 'กรุณาระบุระดับและหัวข้อ' }, 400);
  }
  const { results: ds } = await c.env.DB.prepare('SELECT name FROM districts').all<{ name: string }>();
  const valid = new Set(ds.map((d) => d.name));
  let districts: string[] = Array.isArray(b.districts) ? b.districts.map(String).filter((d: string) => valid.has(d)) : [];
  if (s.role === 'district') {   // ระดับอำเภอประกาศได้เฉพาะอำเภอตน
    if (!s.district || !valid.has(s.district)) return c.json({ error: 'invalid', message: 'บัญชีนี้ยังไม่ได้กำหนดอำเภอ' }, 400);
    districts = [s.district];
  }
  const hours = num(b.expires_hours, 1, 24 * 14) ?? 24;
  const id = newId('al_');
  const push = b.push !== false;
  await c.env.DB.prepare(
    `INSERT INTO alerts (id, level, title, message, districts, source, created_by, expires_at, pushed_at)
     VALUES (?, ?, ?, ?, ?, 'admin', ?, ?, ?)`
  )
    .bind(id, level, title, message, JSON.stringify(districts), s.uid, new Date(Date.now() + hours * 3600e3).toISOString(),
      push ? new Date().toISOString() : null)
    .run();
  if (push) {
    await enqueuePush(c.env, 'alert', { title, body: message || title, url: '/#home', tag: id, level }, districts);
    c.executionCtx.waitUntil(processPushJobs(c.env));
  }
  await audit(c.env.DB, s.uid, 'alert_create', id, { level, title, districts, push });
  return c.json({ ok: true, id });
});

adminRoutes.post('/alerts/:id/expire', CAN_ALERT, async (c) => {
  const id = c.req.param('id');
  const s = c.get('session');
  if (!['admin', 'province'].includes(s.role)) {
    const a = await c.env.DB.prepare('SELECT created_by FROM alerts WHERE id = ?').bind(id).first<{ created_by: string | null }>();
    if (a?.created_by !== s.uid) return c.json({ error: 'forbidden', message: 'ยุติได้เฉพาะประกาศที่ท่านออกเอง' }, 403);
  }
  await c.env.DB.prepare("UPDATE alerts SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").bind(id).run();
  await audit(c.env.DB, c.get('session').uid, 'alert_expire', id);
  return c.json({ ok: true });
});

/* สายด่วน */
/* ---------- คำขอลงทะเบียน (LINE) ---------- */
const REG_ROLES = ['reporter', 'school', 'affiliation', 'district', 'province'];

adminRoutes.get('/registrations', ADMIN_ONLY, async (c) => {
  const [u, a] = await Promise.all([
    c.env.DB.prepare(
      `SELECT id, fullname, phone, role, affiliation_id, district, request_note, line_name, created_at,
              (SELECT school_code FROM schools WHERE id = users.school_id) AS school_code,
              (SELECT name FROM schools WHERE id = users.school_id) AS school_name
       FROM users WHERE status = 'pending' ORDER BY created_at`
    ).all(),
    c.env.DB.prepare('SELECT id, name, short_name FROM affiliations ORDER BY sort_order, id').all(),
  ]);
  return c.json({ users: u.results, affiliations: a.results });
});

adminRoutes.post('/registrations/:id', ADMIN_ONLY, async (c) => {
  const id = c.req.param('id');
  const b = await c.req.json<any>().catch(() => ({}));
  const u = await c.env.DB.prepare("SELECT id, line_user_id, school_id FROM users WHERE id = ? AND status = 'pending'").bind(id).first<{ id: string; line_user_id: string | null; school_id: string | null }>();
  const origin = new URL(c.req.url).origin;
  if (!u) return c.json({ message: 'ไม่พบคำขอ หรือดำเนินการไปแล้ว' }, 404);
  const uid = c.get('session').uid;
  if (b.action === 'reject') {
    await c.env.DB.prepare("UPDATE users SET status = 'suspended', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").bind(id).run();
    await audit(c.env.DB, uid, 'registration_reject', id);
    const notified = await linePush(c.env, u.line_user_id, approvalMessage(c.env.APP_NAME, origin, false));
    return c.json({ ok: true, notified });
  }
  if (b.action !== 'approve') return c.json({ message: 'คำสั่งไม่ถูกต้อง' }, 400);
  const role = REG_ROLES.includes(b.role) ? b.role : null;
  if (!role) return c.json({ message: 'กรุณาเลือกบทบาท' }, 400);
  const aff = str(b.affiliation_id, 50) || null;
  if (aff && !(await c.env.DB.prepare('SELECT id FROM affiliations WHERE id = ?').bind(aff).first())) return c.json({ message: 'ไม่พบสังกัด' }, 400);
  if (role === 'affiliation' && !aff) return c.json({ message: 'บทบาทสังกัดต้องเลือกสังกัด' }, 400);
  const district = str(b.district, 100) || null;
  if (role === 'district' && !district) return c.json({ message: 'บทบาทอำเภอต้องเลือกอำเภอ' }, 400);
  // บทบาทสถานศึกษาต้องผูกหน่วยงาน มิฉะนั้นจะไม่เห็นรายงานของหน่วยงานตนเอง
  let schoolId = u.school_id;
  const code = str(b.school_code, 20);
  if (code) {
    const sc = await c.env.DB.prepare('SELECT id FROM schools WHERE school_code = ?').bind(code).first<{ id: string }>();
    if (!sc) return c.json({ message: 'ไม่พบรหัสหน่วยงาน ' + code + ' ในทะเบียน' }, 400);
    schoolId = sc.id;
  }
  if (role === 'school' && !schoolId) return c.json({ message: 'บทบาทสถานศึกษาต้องระบุรหัสหน่วยงาน (ค้นหาได้ในทะเบียนหน่วยงาน)' }, 400);
  await c.env.DB.prepare(
    "UPDATE users SET status = 'active', role = ?, affiliation_id = ?, district = ?, school_id = ?, session_version = session_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
  ).bind(role, aff, district, schoolId, id).run();
  await audit(c.env.DB, uid, 'registration_approve', id, { role, aff, district });
  const notified = await linePush(c.env, u.line_user_id, approvalMessage(c.env.APP_NAME, origin, true, role));
  return c.json({ ok: true, notified });
});

/* ศูนย์พักพิง */
adminRoutes.get('/shelters', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM shelters ORDER BY sort_order, district, name').all();
  return c.json({ shelters: results });
});

adminRoutes.post('/shelters', CAN_SHELTER, async (c) => {
  const { cleanShelter, upsertShelterStmt } = await import('../lib/shelters');
  const b = await c.req.json<any>().catch(() => ({}));
  const s = cleanShelter(b);
  if (typeof s === 'string') return c.json({ error: 'invalid', message: s }, 400);
  await upsertShelterStmt(c.env.DB, s).run();
  await audit(c.env.DB, c.get('session').uid, 'shelter_save', s.id, { name: s.name, status: s.status });
  return c.json({ ok: true, id: s.id });
});

/** นำเข้า CSV: จับคู่กับรายการเดิมด้วย ชื่อ+อำเภอ (มีอยู่แล้ว = ปรับปรุง) */
adminRoutes.post('/shelters/import', CAN_SHELTER, async (c) => {
  const { cleanShelter, upsertShelterStmt, parseShelterCsv } = await import('../lib/shelters');
  const b = await c.req.json<any>().catch(() => ({}));
  const { rows, unknownHeads } = parseShelterCsv(str(b.csv, 400000));
  if (!rows.length) return c.json({ error: 'invalid', message: 'ไม่พบข้อมูล (บรรทัดแรกต้องเป็นหัวตาราง เช่น ชื่อ,อำเภอ,ตำบล,ที่อยู่,lat,lng,รองรับ,เบอร์โทร,สถานะ)' }, 400);
  const { results: cur } = await c.env.DB.prepare('SELECT id, name, district FROM shelters').all<{ id: string; name: string; district: string | null }>();
  const byKey = new Map(cur.map((x) => [x.name.trim() + '|' + (x.district || '').trim(), x.id]));
  const stmts = [], errors: string[] = [];
  let added = 0, updated = 0;
  for (const r of rows) {
    const s = cleanShelter(r);
    if (typeof s === 'string') { errors.push(s); continue; }
    const k = s.name + '|' + (s.district || '');
    const old = byKey.get(k);
    if (old) { s.id = old; updated++; } else { byKey.set(k, s.id); added++; }
    stmts.push(upsertShelterStmt(c.env.DB, s));
  }
  for (let i = 0; i < stmts.length; i += 50) await c.env.DB.batch(stmts.slice(i, i + 50));
  await audit(c.env.DB, c.get('session').uid, 'shelter_import', String(stmts.length), { added, updated, errors: errors.length });
  return c.json({ ok: true, added, updated, errors: errors.slice(0, 20), unknownHeads });
});

adminRoutes.delete('/shelters/:id', CAN_SHELTER, async (c) => {
  const id = c.req.param('id');
  await c.env.DB.prepare('DELETE FROM shelters WHERE id = ?').bind(id).run();
  await audit(c.env.DB, c.get('session').uid, 'shelter_delete', id);
  return c.json({ ok: true });
});

adminRoutes.get('/hotlines', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM hotlines ORDER BY sort_order, name').all();
  return c.json({ hotlines: results });
});

adminRoutes.post('/hotlines', CAN_HOTLINE, async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const name = str(b.name, 120);
  const phone = str(b.phone, 30);
  if (!name || !/^[0-9+\-\s]{3,30}$/.test(phone)) return c.json({ error: 'invalid', message: 'กรอกชื่อและเบอร์ให้ถูกต้อง' }, 400);
  const id = str(b.id, 40) || newId('h_');
  await c.env.DB.prepare(
    `INSERT INTO hotlines (id, name, phone, district, category, sort_order, active) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, phone = excluded.phone, district = excluded.district,
       category = excluded.category, sort_order = excluded.sort_order, active = excluded.active`
  )
    .bind(id, name, phone, str(b.district, 60) || null, str(b.category, 60) || null, num(b.sort_order) ?? 50, b.active === false ? 0 : 1)
    .run();
  await audit(c.env.DB, c.get('session').uid, 'hotline_save', id, { name, phone });
  return c.json({ ok: true, id });
});

adminRoutes.delete('/hotlines/:id', CAN_HOTLINE, async (c) => {
  const id = c.req.param('id');
  await c.env.DB.prepare('DELETE FROM hotlines WHERE id = ?').bind(id).run();
  await audit(c.env.DB, c.get('session').uid, 'hotline_delete', id);
  return c.json({ ok: true });
});

/* ตั้งค่า + สถิติ */
adminRoutes.get('/overview', async (c) => {
  const [subs, sosOpen, jobs, settings, last, tw, sosDevices] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) AS n, SUM(CASE WHEN user_id IS NOT NULL THEN 1 ELSE 0 END) AS staff FROM push_subscriptions').first(),
    c.env.DB.prepare("SELECT COUNT(*) AS n FROM sos_requests WHERE status IN ('new','acknowledged')").first(),
    c.env.DB.prepare('SELECT id, kind, status, sent, failed, removed, created_at, finished_at FROM push_jobs ORDER BY created_at DESC LIMIT 10').all(),
    c.env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>(),
    c.env.DB.prepare("SELECT value FROM cache WHERE key = 'data:last_refresh'").first<{ value: string }>(),
    c.env.DB.prepare("SELECT updated_at FROM cache WHERE key = 'data:water'").first<{ updated_at: string }>(),
    sosDeviceCount(c.env.DB),
  ]);
  return c.json({
    subscriptions: subs,
    sos_devices: sosDevices,
    thaiwater_at: tw?.updated_at ?? null,
    sos_open: (sosOpen as any)?.n ?? 0,
    push_jobs: jobs.results,
    settings: Object.fromEntries(settings.results.map((r) => [r.key, r.value])),
    last_refresh: last ? JSON.parse(last.value) : null,
  });
});

adminRoutes.put('/settings/auto_alerts', ADMIN_ONLY, async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const v = b.value === 'off' ? 'off' : 'on';
  await c.env.DB.prepare("INSERT INTO settings (key, value) VALUES ('auto_alerts', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(v)
    .run();
  await audit(c.env.DB, c.get('session').uid, 'setting', 'auto_alerts', v);
  return c.json({ ok: true, value: v });
});

/** การ์ดเกี่ยวกับระบบ/ติดต่อ/สนับสนุน (หน้าตั้งค่าของผู้ใช้) */
adminRoutes.put('/settings/about', ADMIN_ONLY, async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const { sanitizeAbout } = await import('../lib/about');
  const v = sanitizeAbout(b);
  await c.env.DB.prepare("INSERT INTO settings (key, value) VALUES ('about', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify(v))
    .run();
  await audit(c.env.DB, c.get('session').uid, 'setting', 'about');
  return c.json({ ok: true, about: v });
});

adminRoutes.post('/refresh', ADMIN_ONLY, async (c) => c.json(await refreshSources(c.env)));

/** ส่งแจ้งเตือนทดสอบถึงเครื่องของผู้ใช้คนนี้เท่านั้น */
adminRoutes.post('/push/test', async (c) => {
  const s = c.get('session');
  const { results } = await c.env.DB.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').bind(s.uid).all<any>();
  if (!results.length) return c.json({ error: 'no_subscription', message: 'เครื่องนี้ยังไม่ได้เปิดรับการแจ้งเตือน' }, 400);
  const { sendPush } = await import('../lib/webpush');
  const out = [];
  for (const sub of results.slice(0, 10)) {
    out.push(
      await sendPush(sub, { title: 'ทดสอบการแจ้งเตือน', body: 'NARAPEO FLOOD CARE ส่งการแจ้งเตือนถึงเครื่องนี้ได้', url: '/admin.html', tag: 'test' }, {
        publicKey: c.env.VAPID_PUBLIC_KEY!, privateJwk: c.env.VAPID_PRIVATE_JWK!, subject: c.env.PUSH_SUBJECT,
      })
    );
  }
  return c.json({ results: out });
});
