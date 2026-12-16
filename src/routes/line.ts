/* LINE Login (OpenID Connect) + ลงทะเบียนรออนุมัติ
   ตั้งค่า: vars.LINE_CHANNEL_ID ใน wrangler.jsonc และ secret LINE_CHANNEL_SECRET
   Callback URL ที่ต้องใส่ใน LINE Developers Console: <origin>/api/auth/line/callback */
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv } from '../types';
import { audit, createSession, readSession } from '../lib/auth';
import { b64url, clientIp, enc, fromB64url, randomToken, safeEqual, sha256Hex } from '../lib/util';
import { addNotification, rateTake } from '../rpc/core';
import { logUsage } from '../lib/usage';

const line = new Hono<AppEnv>();

const STATE_COOKIE = 'fc_line';
const REG_COOKIE = 'fc_reg';
const REG_ROLES = ['reporter', 'school', 'affiliation', 'district', 'province'];

const configured = (c: Context<AppEnv>) => !!(c.env.LINE_CHANNEL_ID && c.env.LINE_CHANNEL_SECRET && c.env.SESSION_SECRET);
const callbackUrl = (c: Context<AppEnv>) => new URL(c.req.url).origin + '/api/auth/line/callback';

/* ---------- cookie ที่ลงลายมือชื่อ (HMAC) ---------- */
async function hmac(secret: string, data: string) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}
async function seal(c: Context<AppEnv>, name: string, obj: Record<string, unknown>, ttlSec: number) {
  const body = b64url(enc.encode(JSON.stringify({ ...obj, exp: Date.now() + ttlSec * 1000 })));
  const value = body + '.' + (await hmac(c.env.SESSION_SECRET!, name + '.' + body));
  setCookie(c, name, value, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/api/auth/line', maxAge: ttlSec });
}
async function unseal<T>(c: Context<AppEnv>, name: string): Promise<T | null> {
  const v = getCookie(c, name);
  if (!v || !c.env.SESSION_SECRET) return null;
  const [body, sig] = v.split('.');
  if (!body || !sig || !safeEqual(sig, await hmac(c.env.SESSION_SECRET, name + '.' + body))) return null;
  try {
    const o = JSON.parse(new TextDecoder().decode(fromB64url(body)));
    return o.exp > Date.now() ? (o as T) : null;
  } catch {
    return null;
  }
}
const clear = (c: Context<AppEnv>, name: string) => deleteCookie(c, name, { path: '/api/auth/line', secure: true });

const back = (c: Context<AppEnv>, path: string) => c.redirect(path, 302);

/* ---------- เริ่มล็อกอิน ---------- */
// mode=login (ค่าเริ่มต้น) หรือ mode=link (ผูก LINE กับบัญชีที่ล็อกอินอยู่)
line.get('/start', async (c) => {
  if (!configured(c)) return back(c, '/register.html?error=not_configured');
  const mode = c.req.query('mode') === 'link' ? 'link' : 'login';
  const next = c.req.query('next') === 'admin' ? '/admin.html' : '/report'; // กลับไปหน้าที่กดมา (whitelist)
  let uid = '';
  if (mode === 'link') {
    const s = await readSession(c);
    if (!s) return back(c, '/report?line=login_required');
    uid = s.uid;
  }
  const state = randomToken(16);
  const nonce = randomToken(16);
  await seal(c, STATE_COOKIE, { state, nonce, mode, uid, next }, 600);
  const u = new URL('https://access.line.me/oauth2/v2.1/authorize');
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', c.env.LINE_CHANNEL_ID!);
  u.searchParams.set('redirect_uri', callbackUrl(c));
  u.searchParams.set('state', state);
  u.searchParams.set('nonce', nonce);
  u.searchParams.set('scope', 'openid profile');
  u.searchParams.set('bot_prompt', 'aggressive'); // ชวนเพิ่ม LINE OA เป็นเพื่อน (เมื่อผูก OA กับ channel นี้ใน Console) เพื่อรับแจ้งผลอนุมัติ
  return c.redirect(u.toString(), 302);
});

/* ---------- กลับจาก LINE ---------- */
line.get('/callback', async (c) => {
  if (!configured(c)) return back(c, '/register.html?error=not_configured');
  const st = await unseal<{ state: string; nonce: string; mode: string; uid: string; next?: string }>(c, STATE_COOKIE);
  clear(c, STATE_COOKIE);
  if (c.req.query('error')) return back(c, '/register.html?error=cancelled');
  const code = c.req.query('code');
  if (!st || !code || !safeEqual(String(c.req.query('state') || ''), st.state)) return back(c, '/register.html?error=state');

  // แลก code เป็น token แล้วให้ LINE ตรวจ id_token (ลายเซ็น, aud, nonce, หมดอายุ)
  const tokRes = await fetch('https://api.line.me/oauth2/v2.1/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: callbackUrl(c),
      client_id: c.env.LINE_CHANNEL_ID!, client_secret: c.env.LINE_CHANNEL_SECRET!,
    }),
  });
  if (!tokRes.ok) {
    console.warn('line_token_failed', tokRes.status);
    return back(c, '/register.html?error=token');
  }
  const tok = (await tokRes.json()) as { id_token?: string };
  const verRes = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: tok.id_token || '', client_id: c.env.LINE_CHANNEL_ID!, nonce: st.nonce }),
  });
  if (!verRes.ok) return back(c, '/register.html?error=verify');
  const id = (await verRes.json()) as { sub?: string; name?: string };
  if (!id.sub) return back(c, '/register.html?error=verify');
  const sub = String(id.sub);
  const db = c.env.DB;

  if (st.mode === 'link') {
    const other = await db.prepare('SELECT id FROM users WHERE line_user_id = ? AND id <> ?').bind(sub, st.uid).first();
    if (other) return back(c, '/report?line=already_linked');
    await db.prepare('UPDATE users SET line_user_id = ?, line_name = ? WHERE id = ?').bind(sub, String(id.name || '').slice(0, 100), st.uid).run();
    await audit(db, st.uid, 'line_link', st.uid, { line_user_id: sub });
    c.executionCtx.waitUntil(logUsage(db, { actor: { userId: st.uid, username: '', role: '' }, action: 'line_link', lineId: sub, via: 'line', ip: clientIp(c.req.raw), ua: c.req.header('user-agent') || '' }));
    return back(c, '/report?line=linked');
  }

  const u = await db.prepare('SELECT * FROM users WHERE line_user_id = ?').bind(sub).first<any>();
  if (u) {
    if (u.status === 'pending') return back(c, '/register.html?status=pending');
    if (u.status !== 'active') return back(c, '/register.html?status=suspended');
    await createSession(c, u);
    await audit(db, u.id, 'login_line', u.id, { line_user_id: sub });
    c.executionCtx.waitUntil(logUsage(db, { actor: { userId: u.id, username: u.username, role: u.role }, action: 'login_line', lineId: sub, via: 'line', ip: clientIp(c.req.raw), ua: c.req.header('user-agent') || '' }));
    return back(c, st.next === '/admin.html' ? '/admin.html' : '/report');
  }
  // ยังไม่มีบัญชี → ไปหน้าลงทะเบียน (จำตัวตน LINE ไว้ 30 นาที)
  await seal(c, REG_COOKIE, { sub, name: String(id.name || '').slice(0, 100) }, 1800);
  return back(c, '/register.html');
});

/* ---------- หน้าลงทะเบียน ---------- */
line.get('/status', async (c) => {
  const reg = configured(c) ? await unseal<{ name: string }>(c, REG_COOKIE) : null;
  return c.json({ configured: configured(c), registering: !!reg, name: reg ? reg.name : '' });
});

line.get('/options', async (c) => {
  const [aff, dist] = await Promise.all([
    c.env.DB.prepare('SELECT id, name, short_name FROM affiliations ORDER BY sort_order, id').all(),
    c.env.DB.prepare('SELECT name FROM districts ORDER BY id').all<{ name: string }>(),
  ]);
  return c.json({ affiliations: aff.results, districts: dist.results.map((d) => d.name) }, 200, { 'Cache-Control': 'public, max-age=300' });
});

line.post('/register', async (c) => {
  if (!configured(c)) return c.json({ ok: false, message: 'ยังไม่ได้ตั้งค่า LINE Login' }, 400);
  const reg = await unseal<{ sub: string; name: string }>(c, REG_COOKIE);
  if (!reg) return c.json({ ok: false, message: 'หมดเวลาลงทะเบียน กรุณาเข้าสู่ระบบด้วย LINE อีกครั้ง' }, 400);
  const ipKey = (await sha256Hex(clientIp(c.req.raw))).slice(0, 16);
  if (!(await rateTake(c.env.DB, 'reg_ip:' + ipKey, 1, 10, 3600))) {
    return c.json({ ok: false, message: 'ลงทะเบียนบ่อยเกินไป กรุณาลองใหม่ภายหลัง' }, 429);
  }
  const b = await c.req.json<any>().catch(() => ({}));
  const t = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
  const fullname = t(b.fullname, 200);
  const phone = t(b.phone, 20).replace(/[^\d+\-\s]/g, '');
  const role = REG_ROLES.includes(b.role) ? b.role : 'reporter';
  const district = t(b.district, 100);
  const position = t(b.position, 100);
  const schoolName = t(b.school_name, 200);
  const schoolCode = t(b.school_code, 20).replace(/[^0-9A-Za-z-]/g, '');
  const note = t(b.note, 500);
  if (!fullname) return c.json({ ok: false, message: 'กรุณากรอกชื่อ-สกุล' }, 400);
  if (!/^[0-9+\-\s]{9,20}$/.test(phone)) return c.json({ ok: false, message: 'กรุณากรอกเบอร์โทรศัพท์ให้ถูกต้อง' }, 400);
  if ((role === 'school' || role === 'reporter') && !schoolName) return c.json({ ok: false, message: 'กรุณากรอกชื่อสถานศึกษา/หน่วยงาน' }, 400);

  const aff = t(b.affiliation_id, 50);
  const affOk = aff ? await c.env.DB.prepare('SELECT id FROM affiliations WHERE id = ?').bind(aff).first() : null;
  let schoolId: string | null = null;
  if (schoolCode) {
    const sc = await c.env.DB.prepare('SELECT id FROM schools WHERE school_code = ?').bind(schoolCode).first<{ id: string }>();
    schoolId = sc ? sc.id : null;
  }
  const requestNote = [
    position && 'ตำแหน่ง: ' + position,
    schoolName && 'หน่วยงาน: ' + schoolName,
    schoolCode && 'รหัส: ' + schoolCode,
    note && 'หมายเหตุ: ' + note,
  ].filter(Boolean).join(' · ');

  const exists = await c.env.DB.prepare('SELECT id FROM users WHERE line_user_id = ?').bind(reg.sub).first();
  if (exists) return c.json({ ok: false, message: 'บัญชี LINE นี้ลงทะเบียนไว้แล้ว' }, 409);
  const uid = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO users (id, username, password_hash, fullname, role, province, district, school_id, affiliation_id, phone, line_user_id, line_name, request_note, status)
     VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`
  )
    .bind(uid, fullname, role, c.env.DEFAULT_PROVINCE, district || null, schoolId, affOk ? aff : null, phone, reg.sub, reg.name, requestNote || null)
    .run();
  await addNotification(c.env.DB, 'new_user', 'ผู้ใช้ใหม่ขอลงทะเบียน: ' + fullname + (schoolName ? ' (' + schoolName + ')' : ''), 'admin', '', uid);
  await audit(c.env.DB, uid, 'register_line', uid, { role });
  clear(c, REG_COOKIE);
  return c.json({ ok: true });
});

export default line;
