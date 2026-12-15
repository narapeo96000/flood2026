import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { cacheGet } from '../lib/cache';
import { enqueuePush, parsePrefs, processPushJobs } from '../lib/push';
import { clientIp, newId, num, rateLimit, sha256Hex, str } from '../lib/util';
import { readSession } from '../lib/auth';
import { DISTRICT_CENTERS, type RainStation, type WaterStation } from '../lib/sources';
import { publicFloodSummary } from '../rpc/dash';
import { readAbout } from '../lib/about';

const pub = new Hono<AppEnv>();

const ACTIVE_ALERTS_SQL = `SELECT id, level, title, message, districts, source, created_at, expires_at FROM alerts
  WHERE expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
  ORDER BY created_at DESC LIMIT 30`;

function mapAlert(a: any) {
  return { ...a, districts: JSON.parse(a.districts || '[]') };
}

pub.get('/config', async (c) => {
  const [lat, lng] = c.env.MAP_CENTER.split(',').map(Number);
  const about = await readAbout(c.env.DB).catch(() => null);
  return c.json({
    about,
    appName: c.env.APP_NAME,
    province: c.env.DEFAULT_PROVINCE,
    mapCenter: { lat, lng },
    thresholds: { riskCm: Number(c.env.RISK_CM), severeCm: Number(c.env.SEVERE_CM) },
    vapidPublicKey: c.env.VAPID_PUBLIC_KEY ?? null,
  });
});

pub.get('/districts', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT name FROM districts ORDER BY id').all<{ name: string }>();
  return c.json({ districts: results.map((r) => r.name) });
});

pub.get('/hotlines', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, name, phone, district, category FROM hotlines WHERE active = 1 ORDER BY sort_order, name'
  ).all();
  return c.json({ hotlines: results });
});

pub.get('/alerts', async (c) => {
  const { results } = await c.env.DB.prepare(ACTIVE_ALERTS_SQL).all();
  return c.json({ alerts: results.map(mapAlert) });
});

pub.get('/water', async (c) => {
  const d = await cacheGet<{ updated_at: string; stations: WaterStation[] }>(c.env.DB, 'data:water');
  return c.json(d ?? { updated_at: null, stations: [] });
});

pub.get('/rain', async (c) => {
  const d = await cacheGet<{ updated_at: string; stations: RainStation[] }>(c.env.DB, 'data:rain');
  return c.json(d ?? { updated_at: null, stations: [] });
});

/** ข้อมูลรวมสำหรับหน้าแรกและโหมดออฟไลน์ */
pub.get('/snapshot', async (c) => {
  const [alerts, hotlines, water, rain, radarAt] = await Promise.all([
    c.env.DB.prepare(ACTIVE_ALERTS_SQL).all(),
    c.env.DB.prepare('SELECT id, name, phone, district, category FROM hotlines WHERE active = 1 ORDER BY sort_order, name').all(),
    cacheGet<{ updated_at: string; stations: WaterStation[] }>(c.env.DB, 'data:water'),
    cacheGet<{ updated_at: string; stations: RainStation[] }>(c.env.DB, 'data:rain'),
    cacheGet<string>(c.env.DB, 'radar:updated_at'),
  ]);
  const ws = water?.stations ?? [];
  const rs = rain?.stations ?? [];
  return c.json({
    generated_at: new Date().toISOString(),
    alerts: alerts.results.map(mapAlert),
    hotlines: hotlines.results,
    water: {
      updated_at: water?.updated_at ?? null,
      count: ws.length,
      overflow: ws.filter((s) => (s.percent ?? 0) >= 100).length,
      near: ws.filter((s) => (s.percent ?? 0) >= 90 && (s.percent ?? 0) < 100).length,
      top: [...ws].filter((s) => s.percent != null).sort((a, b) => (b.percent ?? 0) - (a.percent ?? 0)).slice(0, 5),
    },
    rain: {
      updated_at: rain?.updated_at ?? null,
      count: rs.length,
      heavy: rs.filter((s) => (s.rain_24h ?? 0) > 35).length,
      top: [...rs].sort((a, b) => (b.rain_24h ?? 0) - (a.rain_24h ?? 0)).slice(0, 5),
    },
    radar_updated_at: radarAt,
  });
});

/** สถานการณ์น้ำท่วมของหน่วยงาน (หน้าแรก) — เฉพาะรายงานที่รับเรื่องแล้ว แคชที่ edge 60 วินาที */
pub.get('/flood-summary', async (c) => {
  const cache = caches.default;
  const key = new Request(new URL('/api/flood-summary', c.req.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;
  const data = await publicFloodSummary(c.env.DB, 'นราธิวาส');
  const res = c.json({ generated_at: new Date().toISOString(), ...data }, 200, { 'Cache-Control': 'public, max-age=60' });
  c.executionCtx.waitUntil(cache.put(key, res.clone()));
  return res;
});

/** ศูนย์พักพิง (หน้า "ช่วยเหลือ") — เฉพาะที่เปิดแสดงผล */
pub.get('/shelters', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, code, name, district, subdistrict, address, lat, lng, capacity, occupancy, phone, facilities, status, note, updated_at
     FROM shelters WHERE active = 1
     ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'full' THEN 1 WHEN 'standby' THEN 2 ELSE 3 END, sort_order, district, name`
  ).all();
  const src = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'shelters_source'").first<{ value: string }>();
  return c.json({ shelters: results, source: src?.value ?? null }, 200, { 'Cache-Control': 'public, max-age=60' });
});

/** ภาพเรดาร์ล่าสุดจาก R2 */
pub.get('/radar/nrt.jpg', async (c) => {
  const obj = await c.env.IMAGES.get('radar/nrt240_latest.jpg');
  if (!obj) return c.json({ error: 'no_radar' }, 404);
  return new Response(obj.body, {
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=120',
      'X-Fetched-At': obj.customMetadata?.fetched_at ?? '',
    },
  });
});

/* ---------- SOS ---------- */

const NEEDS = ['อพยพ', 'ติดอยู่ในบ้าน', 'ผู้ป่วย/ผู้สูงอายุ', 'เด็กเล็ก', 'อาหาร/น้ำดื่ม', 'ยารักษาโรค', 'ไฟฟ้าดูด/ไฟไหม้', 'ดินถล่ม'];

function nearestDistrict(lat: number, lng: number, stations: { lat: number; lng: number; district: string }[]) {
  let best = '';
  let bestD = Infinity;
  for (const s of stations) {
    const d = (s.lat - lat) ** 2 + ((s.lng - lng) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s.district;
    }
  }
  return Math.sqrt(bestD) * 111 < 30 ? best : ""; // ไกลจากศูนย์กลางอำเภอเกิน 30 กม. ถือว่าไม่ทราบ
}

pub.post('/sos', async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const ipHash = (await sha256Hex(clientIp(c.req.raw) + (c.env.SESSION_SECRET ?? ''))).slice(0, 24);
  const clientId = str(b.client_id, 64) || null;

  // ส่งซ้ำจากคิวออฟไลน์: คืนผลเดิม
  if (clientId) {
    const dup = await c.env.DB.prepare('SELECT id, status FROM sos_requests WHERE client_id = ?').bind(clientId).first();
    if (dup) return c.json({ ok: true, duplicate: true, ...dup });
  }
  if (!(await rateLimit(c.env.KV, 'sos:' + ipHash, 5, 600))) {
    return c.json({ error: 'rate_limited', message: 'ส่งคำขอถี่เกินไป หากเร่งด่วนโปรดโทร 1784 หรือ 191' }, 429);
  }

  const lat = num(b.lat, -90, 90);
  const lng = num(b.lng, -180, 180);
  const phone = str(b.phone, 20).replace(/[^0-9+]/g, '');
  if ((lat == null || lng == null) && phone.length < 9) {
    return c.json({ error: 'invalid', message: 'ต้องมีพิกัดหรือเบอร์โทรอย่างน้อยหนึ่งอย่าง' }, 400);
  }
  const needs = Array.isArray(b.needs) ? b.needs.map(String).filter((x: string) => NEEDS.includes(x)) : [];
  let district = '';
  if (lat != null && lng != null) {
    district = nearestDistrict(lat, lng, DISTRICT_CENTERS);
  }
  const s = await readSession(c);
  const id = newId('sos_');
  await c.env.DB.prepare(
    `INSERT INTO sos_requests (id, client_id, lat, lng, accuracy_m, phone, name, people_count, needs, note, district, user_id, ip_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id, clientId, lat, lng, num(b.accuracy, 0, 100000), phone || null, str(b.name, 100) || null,
      num(b.people_count, 1, 9999), JSON.stringify(needs), str(b.note, 500) || null, district || null,
      s?.uid ?? null, ipHash
    )
    .run();

  await enqueuePush(c.env, 'sos', {
    title: `🆘 SOS ใหม่${district ? ' อ.' + district : ''}`,
    body: [needs.join(', '), b.people_count ? `${b.people_count} คน` : '', phone].filter(Boolean).join(' · ') || 'มีผู้ขอความช่วยเหลือ',
    url: '/admin.html#sos',
    tag: id,
    level: 'severe',
  });
  c.executionCtx.waitUntil(processPushJobs(c.env, 30));
  return c.json({ ok: true, id, status: 'new', district });
});

/** ผู้ส่งตรวจสถานะคำขอของตัวเองด้วย client_id */
pub.get('/sos/status/:clientId', async (c) => {
  const r = await c.env.DB.prepare('SELECT status, handled_at FROM sos_requests WHERE client_id = ?')
    .bind(c.req.param('clientId').slice(0, 64))
    .first();
  return r ? c.json(r) : c.json({ error: 'not_found' }, 404);
});

/* ---------- Web Push subscription ---------- */

pub.post('/push/subscribe', async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const sub = b.subscription ?? {};
  const endpoint = str(sub.endpoint, 1000);
  const p256dh = str(sub.keys?.p256dh, 200);
  const auth = str(sub.keys?.auth, 100);
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) return c.json({ error: 'invalid_subscription' }, 400);
  const ipHash = (await sha256Hex(clientIp(c.req.raw))).slice(0, 24);
  if (!(await rateLimit(c.env.KV, 'sub:' + ipHash, 20, 3600))) return c.json({ error: 'rate_limited' }, 429);

  const prefs = parsePrefs(JSON.stringify(b.prefs ?? {}));
  const s = await readSession(c);
  if (!s) prefs.sos = false; // แจ้งเตือน SOS เฉพาะเจ้าหน้าที่
  await c.env.DB.prepare(
    `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, user_id, prefs, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
       user_id = COALESCE(excluded.user_id, push_subscriptions.user_id), prefs = excluded.prefs,
       fail_count = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`
  )
    .bind(newId('ps_'), endpoint, p256dh, auth, s?.uid ?? null, JSON.stringify(prefs), str(c.req.header('user-agent'), 200))
    .run();
  return c.json({ ok: true, prefs });
});

pub.post('/push/unsubscribe', async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const endpoint = str(b.endpoint, 1000);
  if (endpoint) await c.env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
  return c.json({ ok: true });
});

export default pub;
