/* ดึงข้อมูลภายนอก: ระดับน้ำและฝน 24 ชม. (ThaiWater สสน.) + เรดาร์ฝนนราธิวาส (กรมอุตุฯ) */
import type { Env } from '../types';
import { enqueuePush } from './push';
import { newId } from './util';
import { cacheGet, cachePut, cooldown } from './cache';

const TW = 'https://api-v3.thaiwater.net/api/v1/thaiwater30/public';
export const RADAR_URL = 'https://weather.tmd.go.th/nrt/nrt240_latest.jpg';
const UA = { 'User-Agent': 'NARAPEO-FLOOD-CARE/1.0 (+https://flood2026.narapeo96000.workers.dev)' };

export interface WaterStation {
  id: number;
  name: string;
  district: string;
  subdistrict: string;
  river: string;
  lat: number;
  lng: number;
  time: string;
  level_msl: number | null;
  prev_msl: number | null;
  bank_msl: number | null;
  percent: number | null; // ร้อยละความจุลำน้ำ (100 = ระดับตลิ่ง)
  diff_bank: number | null;
  situation: number | null; // 1-5 ของ สสน.
  agency: string;
}

export interface RainStation {
  id: number;
  name: string;
  district: string;
  lat: number;
  lng: number;
  time: string;
  rain_24h: number | null;
  rain_1h: number | null;
}

const f = (v: unknown) => {
  const n = parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : null;
};

async function getJson(url: string) {
  const res = await fetch(url, { headers: UA, cf: { cacheTtl: 120 } } as RequestInit);
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json<any>();
}

export async function fetchWater(env: Env): Promise<WaterStation[]> {
  return parseWater(await getJson(`${TW}/waterlevel_load?province_code=${env.PROVINCE_CODE}`), env.PROVINCE_CODE);
}

export function parseWater(j: any, code: string): WaterStation[] {
  const rows: any[] = j?.waterlevel_data?.data ?? [];
  return rows
    .filter((x) => x?.geocode?.province_code === code && x?.station)
    .map((x) => ({
      id: x.station.id,
      name: x.station.tele_station_name?.th ?? '',
      district: x.geocode.amphoe_name?.th ?? '',
      subdistrict: x.geocode.tumbon_name?.th ?? '',
      river: x.river_name ?? '',
      lat: x.station.tele_station_lat,
      lng: x.station.tele_station_long,
      time: x.waterlevel_datetime,
      level_msl: f(x.waterlevel_msl),
      prev_msl: f(x.waterlevel_msl_previous),
      bank_msl: f(x.station.min_bank),
      percent: f(x.storage_percent),
      diff_bank: f(x.diff_wl_bank),
      situation: typeof x.situation_level === 'number' ? x.situation_level : null,
      agency: x.agency?.agency_shortname?.th ?? '',
    }));
}

export async function fetchRain(env: Env): Promise<RainStation[]> {
  return parseRain(await getJson(`${TW}/rain_24h?province_code=${env.PROVINCE_CODE}`), env.PROVINCE_CODE);
}

export function parseRain(j: any, code: string): RainStation[] {
  const rows: any[] = j?.data ?? [];
  return rows
    .filter((x) => x?.geocode?.province_code === code && x?.station)
    .map((x) => ({
      id: x.station.id,
      name: x.station.tele_station_name?.th ?? '',
      district: x.geocode.amphoe_name?.th ?? '',
      lat: x.station.tele_station_lat,
      lng: x.station.tele_station_long,
      time: x.rainfall_datetime,
      rain_24h: f(x.rain_24h),
      rain_1h: f(x.rain_1h),
    }));
}

/** เก็บภาพเรดาร์ล่าสุดลง R2 (เฉพาะเมื่อภาพเปลี่ยน) */
export async function refreshRadar(env: Env): Promise<string> {
  const res = await fetch(RADAR_URL, { headers: UA });
  if (!res.ok) throw new Error('radar HTTP ' + res.status);
  const buf = await res.arrayBuffer();
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-1', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const prev = await cacheGet<string>(env.DB, 'radar:hash');
  if (prev === digest) return 'unchanged';
  await env.IMAGES.put('radar/nrt240_latest.jpg', buf, {
    httpMetadata: { contentType: 'image/jpeg' },
    customMetadata: { fetched_at: new Date().toISOString() },
  });
  await cachePut(env.DB, 'radar:hash', digest);
  await cachePut(env.DB, 'radar:updated_at', new Date().toISOString());
  return 'updated';
}

/* ---------- เกณฑ์เตือนอัตโนมัติ ---------- */
export const WATER_WARN_PCT = 90; // ใกล้ล้นตลิ่ง
export const WATER_SEVERE_PCT = 100; // ล้นตลิ่ง
export const RAIN_HEAVY_MM = 90; // ฝนหนักมาก (เกณฑ์กรมอุตุฯ: > 90 มม./24 ชม.)

async function createAutoAlert(env: Env, level: string, title: string, message: string, districts: string[]) {
  const id = newId('al_');
  const expires = new Date(Date.now() + 6 * 3600 * 1000).toISOString();
  await env.DB.prepare(
    `INSERT INTO alerts (id, level, title, message, districts, source, expires_at, pushed_at)
     VALUES (?, ?, ?, ?, ?, 'auto', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`
  )
    .bind(id, level, title, message, JSON.stringify(districts), expires)
    .run();
  await enqueuePush(env, 'alert', { title, body: message, url: '/#home', tag: id, level }, districts);
}

/** ตรวจข้อมูลล่าสุดแล้วออกประกาศอัตโนมัติ (มีช่วงพักกันแจ้งซ้ำ) */
const fresh = (time: unknown) => Date.now() - Date.parse(String(time ?? '').slice(0, 16).replace(' ', 'T') + ':00+07:00') < 3 * 3600 * 1000;

/** รับข้อมูล ThaiWater ดิบจากตัวส่งต่อ (Apps Script) เพราะ สสน. ตอบ 429 เมื่อเรียกจาก Cloudflare โดยตรง */
export async function ingestThaiwater(env: Env, body: any) {
  const at = new Date().toISOString();
  const water = parseWater(body?.water, env.PROVINCE_CODE), rain = parseRain(body?.rain, env.PROVINCE_CODE);
  if (water.length) await cachePut(env.DB, 'data:water', { updated_at: at, stations: water });
  if (rain.length) await cachePut(env.DB, 'data:rain', { updated_at: at, stations: rain });
  await checkAutoAlerts(env, water, rain);
  return { ok: water.length + rain.length > 0, water: water.length, rain: rain.length };
}

export async function checkAutoAlerts(env: Env, water: WaterStation[], rain: RainStation[]) {
  const setting = await env.DB.prepare("SELECT value FROM settings WHERE key = 'auto_alerts'").first<{ value: string }>();
  if (setting?.value === 'off') return;

  for (const s of water) {
    if (s.percent == null) continue;
    if (!fresh(s.time)) continue;
    const where = `${s.name} ต.${s.subdistrict} อ.${s.district}${s.river ? ' (' + s.river + ')' : ''}`;
    if (s.percent >= WATER_SEVERE_PCT && (await cooldown(env.DB, `w5:${s.id}`, 6))) {
      await createAutoAlert(
        env,
        'severe',
        `น้ำล้นตลิ่ง อ.${s.district}`,
        `สถานี${where} ระดับน้ำ ${s.percent.toFixed(0)}% ของตลิ่ง (${s.time} น.) ประชาชนริมน้ำเตรียมอพยพ`,
        [s.district]
      );
    } else if (s.percent >= WATER_WARN_PCT && s.percent < WATER_SEVERE_PCT && (await cooldown(env.DB, `w4:${s.id}`, 6))) {
      await createAutoAlert(
        env,
        'warning',
        `ระดับน้ำใกล้ล้นตลิ่ง อ.${s.district}`,
        `สถานี${where} ระดับน้ำ ${s.percent.toFixed(0)}% ของตลิ่ง (${s.time} น.) โปรดติดตามสถานการณ์`,
        [s.district]
      );
    }
  }

  // ฝนหนักมาก: รวมเป็นรายอำเภอ
  const byDistrict = new Map<string, RainStation>();
  for (const r of rain) {
    if ((r.rain_24h ?? 0) < RAIN_HEAVY_MM || !fresh(r.time)) continue;
    const cur = byDistrict.get(r.district);
    if (!cur || (r.rain_24h ?? 0) > (cur.rain_24h ?? 0)) byDistrict.set(r.district, r);
  }
  for (const [district, r] of byDistrict) {
    if (await cooldown(env.DB, `r:${district}`, 12)) {
      await createAutoAlert(
        env,
        'warning',
        `ฝนตกหนักมาก อ.${district}`,
        `ฝนสะสม 24 ชม. ${r.rain_24h} มม. ที่${r.name} (${r.time} น.) เฝ้าระวังน้ำป่าไหลหลากและดินถล่ม`,
        [district]
      );
    }
  }
}

/** งานตามรอบ: เรดาร์ทุกครั้ง / ThaiWater เฉพาะเมื่อเปิด THAIWATER_SERVER=on
 *  (15 ธ.ค. 2569: api-v3.thaiwater.net ตอบ HTTP 429 ทุกครั้งเมื่อเรียกจาก Cloudflare Workers
 *   จึงให้เบราว์เซอร์ผู้ใช้ดึงข้อมูลเอง และรอช่องทาง API อย่างเป็นทางการจาก สสน. สำหรับประกาศอัตโนมัติ) */
export async function refreshSources(env: Env) {
  const out: Record<string, string> = {};
  const now = new Date().toISOString();
  try {
    out.radar = await refreshRadar(env);
  } catch (e) {
    out.radar = 'error ' + (e as Error).message;
  }
  if (env.THAIWATER_SERVER === 'on') {
    const [w, r] = await Promise.allSettled([fetchWater(env), fetchRain(env)]);
    if (w.status === 'fulfilled' && w.value.length) {
      await cachePut(env.DB, 'data:water', { updated_at: now, stations: w.value });
      out.water = 'ok ' + w.value.length;
    } else out.water = 'error ' + (w.status === 'rejected' ? String(w.reason) : 'empty');
    if (r.status === 'fulfilled' && r.value.length) {
      await cachePut(env.DB, 'data:rain', { updated_at: now, stations: r.value });
      out.rain = 'ok ' + r.value.length;
    } else out.rain = 'error ' + (r.status === 'rejected' ? String(r.reason) : 'empty');
    try {
      await checkAutoAlerts(env, w.status === 'fulfilled' ? w.value : [], r.status === 'fulfilled' ? r.value : []);
    } catch (e) {
      out.auto = 'error ' + (e as Error).message;
    }
  } else {
    out.thaiwater = 'off (browser-side)';
  }
  await cachePut(env.DB, 'data:last_refresh', { at: now, ...out });
  return out;
}

/** ศูนย์กลางอำเภอโดยประมาณ (ใช้ระบุอำเภอของ SOS คร่าว ๆ) */
export const DISTRICT_CENTERS: { district: string; lat: number; lng: number }[] = [
  { district: 'เมืองนราธิวาส', lat: 6.4255, lng: 101.8253 },
  { district: 'ตากใบ', lat: 6.26, lng: 102.05 },
  { district: 'บาเจาะ', lat: 6.51, lng: 101.66 },
  { district: 'ยี่งอ', lat: 6.38, lng: 101.72 },
  { district: 'ระแงะ', lat: 6.297, lng: 101.724 },
  { district: 'รือเสาะ', lat: 6.39, lng: 101.51 },
  { district: 'ศรีสาคร', lat: 6.23, lng: 101.5 },
  { district: 'แว้ง', lat: 5.94, lng: 101.84 },
  { district: 'สุคิริน', lat: 5.95, lng: 101.73 },
  { district: 'สุไหงโก-ลก', lat: 6.03, lng: 101.97 },
  { district: 'สุไหงปาดี', lat: 6.1, lng: 101.88 },
  { district: 'จะแนะ', lat: 6.08, lng: 101.66 },
  { district: 'เจาะไอร้อง', lat: 6.23, lng: 101.81 },
];

const distKm = (lat: number, lng: number, c: { lat: number; lng: number }) =>
  Math.hypot(c.lat - lat, (c.lng - lng) * Math.cos((lat * Math.PI) / 180)) * 111;

/** อำเภอที่ศูนย์กลางใกล้ที่สุด (ไกลเกิน 30 กม. = ไม่ทราบ) */
export function nearestDistrict(lat: number, lng: number): string {
  const [best] = DISTRICT_CENTERS.map((c) => ({ d: c.district, km: distKm(lat, lng, c) })).sort((a, b) => a.km - b.km);
  return best.km < 30 ? best.d : '';
}

/** อำเภอที่อาจเป็นเจ้าของพื้นที่ (รอยต่ออำเภอ): ใช้ให้เจ้าหน้าที่อำเภอข้างเคียงเห็น SOS ด้วย */
export function possibleDistricts(lat: number, lng: number): string[] {
  const list = DISTRICT_CENTERS.map((c) => ({ d: c.district, km: distKm(lat, lng, c) })).sort((a, b) => a.km - b.km);
  const max = list[0].km * 1.6 + 3;
  return list.filter((x) => x.km <= max).map((x) => x.d);
}
