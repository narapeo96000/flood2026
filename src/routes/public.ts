import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { cacheGet } from '../lib/cache';
import { enqueuePush, parsePrefs, processPushJobs, sosDeviceCount } from '../lib/push';
import { clientIp, newId, num, rateLimit, sha256Hex, str } from '../lib/util';
import { readSession } from '../lib/auth';
import { nearestDistrict, type RainStation, type WaterStation } from '../lib/sources';
import { rateTake } from '../rpc/core';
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

/* ---------- ภาพดาวเทียม Himawari-9 (NASA GIBS) ---------- */

const SAT_LAYER = 'Himawari_AHI_Band13_Clean_Infrared';
const SAT_BBOX = '2.5,97.5,10.5,106.5'; // lat/lon ภาคใต้ตอนล่าง–มาเลเซีย (WMS 1.3.0 EPSG:4326 = miny,minx,maxy,maxx)
const SAT_STEP = 10 * 60_000;
const SAT_FRAMES = 18; // 3 ชั่วโมงล่าสุด
const SAT_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d0:00Z$/;

/** รายการเวลาภาพที่ NASA มีแล้ว (ล่าสุด 3 ชม.) */
pub.get('/satellite/frames', async (c) => {
  const cacheKey = new Request('https://cache.local/satellite/frames');
  const hit = await caches.default.match(cacheKey);
  if (hit) return hit;
  const now = Date.now();
  const from = new Date(now - 8 * 3600_000).toISOString().slice(0, 13) + ':00:00Z';
  const to = new Date(now + 3600_000).toISOString().slice(0, 13) + ':00:00Z';
  const url = `https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/1.0.0/${SAT_LAYER}/default/2km/all/${from}--${to}.xml`;
  const res = await fetch(url, { cf: { cacheTtl: 0 } });
  if (!res.ok) return c.json({ error: 'gibs_' + res.status }, 502);
  const xml = await res.text();
  const domain = /<Domain>([^<]*)<\/Domain>/.exec(xml)?.[1] ?? '';
  const times: number[] = [];
  for (const part of domain.split(',')) {
    const [s, e] = part.trim().split('/'); // ช่วงเวลา start/end/PT10M
    const start = Date.parse(s);
    const end = Date.parse(e ?? s);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    for (let t = Math.max(start, end - SAT_FRAMES * SAT_STEP); t <= end; t += SAT_STEP) times.push(t);
  }
  times.sort((a, b) => a - b);
  const frames = times.slice(-SAT_FRAMES).map((t) => new Date(t).toISOString().replace('.000Z', 'Z'));
  const out = c.json({ frames, bbox: SAT_BBOX.split(',').map(Number) }, 200, { 'Cache-Control': 'public, max-age=300' });
  c.executionCtx.waitUntil(caches.default.put(cacheKey, out.clone()));
  return out;
});

/** ภาพดาวเทียม 1 เฟรม (พร็อกซีพร้อมแคช เพราะภาพแต่ละเวลาไม่เปลี่ยนแล้ว) */
pub.get('/satellite/frame/:time', async (c) => {
  const time = c.req.param('time').replace(/\.jpg$/, '');
  if (!SAT_TIME_RE.test(time) || Date.parse(time) > Date.now()) return c.json({ error: 'bad_time' }, 400);
  const cacheKey = new Request('https://cache.local/satellite/frame/' + time);
  const hit = await caches.default.match(cacheKey);
  if (hit) return hit;
  const q = new URLSearchParams({
    SERVICE: 'WMS', REQUEST: 'GetMap', VERSION: '1.3.0', CRS: 'EPSG:4326', BBOX: SAT_BBOX,
    WIDTH: '560', HEIGHT: '498', FORMAT: 'image/jpeg', STYLES: ',',
    LAYERS: `${SAT_LAYER},Coastlines_15m`, TIME: time,
  });
  const res = await fetch('https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?' + q);
  if (!res.ok || !(res.headers.get('Content-Type') ?? '').startsWith('image/')) return c.json({ error: 'gibs_' + res.status }, 502);
  const out = new Response(res.body, {
    headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400, immutable' },
  });
  c.executionCtx.waitUntil(caches.default.put(cacheKey, out.clone()));
  return out;
});

/** ภาพดาวเทียมกรมอุตุฯ (sattmet.tmd.go.th มีแต่ http จึงพร็อกซีเป็น https ให้แอป) */
const TMD_SAT: Record<string, { url: string; type: string; ttl: number }> = {
  'loop.mp4': { url: 'http://www.sattmet.tmd.go.th/satmet/thai/loop/enh/anigif.mp4', type: 'video/mp4', ttl: 600 },
  'legend.png': { url: 'http://www.sattmet.tmd.go.th/satmet/icon%20image/temp2.PNG', type: 'image/png', ttl: 86400 },
};
pub.get('/tmd-sat/:name', async (c) => {
  const src = TMD_SAT[c.req.param('name')];
  if (!src) return c.json({ error: 'not_found' }, 404);
  const key = 'https://cache.local/tmd-sat/' + c.req.param('name');
  // ส่ง Range ไปด้วย เพื่อให้ Safari/iOS เล่นวิดีโอได้ (cache.match ตอบ 206 ให้เอง)
  const range = c.req.header('Range');
  const lookup = () => caches.default.match(new Request(key, { headers: range ? { Range: range } : {} }));
  let hit = await lookup();
  if (!hit) {
    const res = await fetch(src.url);
    if (!res.ok) return c.json({ error: 'tmd_' + res.status }, 502);
    const body = await res.arrayBuffer();
    const full = new Response(body, {
      headers: {
        'Content-Type': src.type,
        'Cache-Control': `public, max-age=${src.ttl}`,
        'Last-Modified': res.headers.get('Last-Modified') ?? '',
        'Accept-Ranges': 'bytes',
      },
    });
    await caches.default.put(key, full.clone());
    hit = range ? (await lookup()) ?? full : full;
  }
  return hit;
});

/* ---------- SOS ---------- */

const NEEDS = ['อพยพ', 'ติดอยู่ในบ้าน', 'ผู้ป่วย/ผู้สูงอายุ', 'เด็กเล็ก', 'อาหาร/น้ำดื่ม', 'ยารักษาโรค', 'ไฟฟ้าดูด/ไฟไหม้', 'ดินถล่ม'];

pub.post('/sos', async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const ipHash = (await sha256Hex(clientIp(c.req.raw) + (c.env.SESSION_SECRET ?? ''))).slice(0, 24);
  const clientId = str(b.client_id, 64) || null;

  // ส่งซ้ำจากคิวออฟไลน์: คืนผลเดิม
  if (clientId) {
    const dup = await c.env.DB.prepare('SELECT id, status FROM sos_requests WHERE client_id = ?').bind(clientId).first();
    if (dup) return c.json({ ok: true, duplicate: true, ...dup });
  }

  const lat = num(b.lat, -90, 90);
  const lng = num(b.lng, -180, 180);
  const phone = str(b.phone, 20).replace(/[^0-9+]/g, '');
  if ((lat == null || lng == null) && phone.length < 9) {
    return c.json({ error: 'invalid', message: 'ต้องมีพิกัดหรือเบอร์โทรอย่างน้อยหนึ่งอย่าง' }, 400);
  }
  // จำกัดต่อผู้ขอ (เบอร์/จุดพิกัด) เป็นหลัก ส่วนต่อ IP ตั้งไว้สูง เพราะเน็ตมือถือและ Wi-Fi ศูนย์พักพิงใช้ IP ร่วมกันหลายคน
  const who = phone.length >= 9 ? 'p' + phone.slice(-9) : `g${lat?.toFixed(3)},${lng?.toFixed(3)}`;
  const whoKey = 'sos_who:' + (await sha256Hex(who + (c.env.SESSION_SECRET ?? ''))).slice(0, 24);
  if (!(await rateTake(c.env.DB, whoKey, 1, 5, 600)) || !(await rateTake(c.env.DB, 'sos_ip:' + ipHash, 1, 150, 600))) {
    return c.json({ error: 'rate_limited', message: 'ส่งคำขอถี่เกินไป คำขอก่อนหน้าอยู่ในระบบแล้ว หากเร่งด่วนโปรดโทร 1784 หรือ 191' }, 429);
  }
  const needs = Array.isArray(b.needs) ? b.needs.map(String).filter((x: string) => NEEDS.includes(x)) : [];
  let district = '';
  if (lat != null && lng != null) {
    district = nearestDistrict(lat, lng);
  }
  const s = await readSession(c);
  const id = newId('sos_');
  // เวลาที่กดขอจริง (คำขอที่ค้างในเครื่องมาถึงช้าได้) รับเฉพาะช่วง 7 วันย้อนหลัง ไม่เกินเวลาปัจจุบัน
  const at = Date.parse(str(b.created_at, 40));
  const requestedAt = Number.isFinite(at) && at > Date.now() - 7 * 864e5 && at <= Date.now() + 60e3 ? new Date(Math.min(at, Date.now())).toISOString() : null;
  const ins = await c.env.DB.prepare(
    `INSERT INTO sos_requests (id, client_id, lat, lng, accuracy_m, phone, name, people_count, needs, note, district, user_id, ip_hash, requested_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
  )
    .bind(
      id, clientId, lat, lng, num(b.accuracy, 0, 100000), phone || null, str(b.name, 100) || null,
      num(b.people_count, 1, 9999), JSON.stringify(needs), str(b.note, 500) || null, district || null,
      s?.uid ?? null, ipHash, requestedAt
    )
    .run();
  if (!ins.meta.changes) return c.json({ ok: true, duplicate: true, status: 'new' }); // ส่งพร้อมกันจากหน้าเว็บและ service worker

  await enqueuePush(c.env, 'sos', {
    title: `🆘 SOS ใหม่${district ? ' อ.' + district : ''}`,
    body: [needs.join(', '), b.people_count ? `${num(b.people_count, 1, 9999) ?? 1} คน` : ''].filter(Boolean).join(' · ') || 'มีผู้ขอความช่วยเหลือ',
    url: '/admin.html#sos',
    tag: id,
    level: 'severe',
  });
  const devices = await sosDeviceCount(c.env.DB);
  c.executionCtx.waitUntil(processPushJobs(c.env, 30));
  return c.json({ ok: true, id, status: 'new', district, notified: devices > 0 });
});

/** ผู้ส่งตรวจสถานะคำขอของตัวเองด้วย client_id */
pub.get('/sos/status/:clientId', async (c) => {
  const r = await c.env.DB.prepare('SELECT status, handled_at, created_at FROM sos_requests WHERE client_id = ?')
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
