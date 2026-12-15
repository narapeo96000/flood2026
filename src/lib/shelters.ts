/* ศูนย์พักพิงชั่วคราว */
import { newId, num, str } from './util';

export const SHELTER_STATUS = ['open', 'full', 'standby', 'closed'] as const;
export type ShelterStatus = (typeof SHELTER_STATUS)[number];

const STATUS_TH: Record<string, ShelterStatus> = {
  'เปิด': 'open', 'เปิดรับ': 'open', 'open': 'open',
  'เต็ม': 'full', 'full': 'full',
  'เตรียมพร้อม': 'standby', 'สำรอง': 'standby', 'standby': 'standby',
  'ปิด': 'closed', 'closed': 'closed',
};

const intOrNull = (v: unknown) => {
  const n = num(v);
  return n == null || !Number.isFinite(n) || n < 0 ? null : Math.round(n);
};
const coord = (v: unknown, lo: number, hi: number) => {
  const n = num(v);
  return n != null && n >= lo && n <= hi ? n : null;
};

export interface ShelterInput {
  id: string; name: string; district: string | null; subdistrict: string | null; address: string | null;
  lat: number | null; lng: number | null; capacity: number | null; occupancy: number | null; phone: string | null;
  facilities: string | null; status: ShelterStatus; note: string | null; sort_order: number; active: number;
}

/** ตรวจ/ทำความสะอาดข้อมูล — คืนข้อความผิดพลาดเมื่อไม่ผ่าน */
export function cleanShelter(b: any): ShelterInput | string {
  const name = str(b?.name, 160);
  if (!name) return 'กรุณากรอกชื่อศูนย์พักพิง';
  const phone = str(b?.phone, 40);
  if (phone && !/^[0-9+\-\s,]{3,40}$/.test(phone)) return 'เบอร์โทรไม่ถูกต้อง: ' + name;
  const lat = coord(b?.lat, 5.0, 7.5), lng = coord(b?.lng, 100.5, 102.8);   // กรอบพื้นที่ จ.นราธิวาสและใกล้เคียง
  const st = STATUS_TH[String(b?.status ?? '').trim().toLowerCase()] || STATUS_TH[String(b?.status ?? '').trim()] || 'standby';
  return {
    id: str(b?.id, 40) || newId('sh_'),
    name,
    district: str(b?.district, 80) || null,
    subdistrict: str(b?.subdistrict, 80) || null,
    address: str(b?.address, 300) || null,
    lat: lat != null && lng != null ? lat : null,
    lng: lat != null && lng != null ? lng : null,
    capacity: intOrNull(b?.capacity),
    occupancy: intOrNull(b?.occupancy),
    phone: phone || null,
    facilities: str(b?.facilities, 300) || null,
    status: st,
    note: str(b?.note, 500) || null,
    sort_order: intOrNull(b?.sort_order) ?? 50,
    active: b?.active === false || b?.active === 0 || b?.active === '0' ? 0 : 1,
  };
}

export function upsertShelterStmt(db: D1Database, s: ShelterInput) {
  return db.prepare(
    `INSERT INTO shelters (id, name, district, subdistrict, address, lat, lng, capacity, occupancy, phone, facilities, status, note, sort_order, active, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, district = excluded.district, subdistrict = excluded.subdistrict,
       address = excluded.address, lat = excluded.lat, lng = excluded.lng, capacity = excluded.capacity, occupancy = excluded.occupancy,
       phone = excluded.phone, facilities = excluded.facilities, status = excluded.status, note = excluded.note,
       sort_order = excluded.sort_order, active = excluded.active, updated_at = excluded.updated_at`
  ).bind(s.id, s.name, s.district, s.subdistrict, s.address, s.lat, s.lng, s.capacity, s.occupancy, s.phone, s.facilities, s.status, s.note, s.sort_order, s.active);
}

/** แปลง CSV (บรรทัดแรกเป็นหัวตาราง ภาษาไทยหรืออังกฤษ) → รายการ */
const HEAD: Record<string, string> = {
  'ชื่อ': 'name', 'ชื่อศูนย์': 'name', 'ชื่อศูนย์พักพิง': 'name', name: 'name',
  'อำเภอ': 'district', district: 'district', 'ตำบล': 'subdistrict', subdistrict: 'subdistrict',
  'ที่อยู่': 'address', 'ที่ตั้ง': 'address', address: 'address',
  'ละติจูด': 'lat', lat: 'lat', latitude: 'lat', 'ลองจิจูด': 'lng', lng: 'lng', lon: 'lng', longitude: 'lng',
  'รองรับ': 'capacity', 'ความจุ': 'capacity', 'รองรับได้': 'capacity', capacity: 'capacity',
  'ผู้พักพิง': 'occupancy', 'ผู้พักพิงขณะนี้': 'occupancy', occupancy: 'occupancy',
  'เบอร์โทร': 'phone', 'โทรศัพท์': 'phone', 'เบอร์ติดต่อ': 'phone', phone: 'phone',
  'สิ่งอำนวยความสะดวก': 'facilities', facilities: 'facilities',
  'สถานะ': 'status', status: 'status', 'หมายเหตุ': 'note', note: 'note', 'พิกัด': 'latlng',
};

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t') { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parseShelterCsv(text: string): { rows: any[]; unknownHeads: string[] } {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { rows: [], unknownHeads: [] };
  const heads = splitCsvLine(lines[0]).map((h) => h.trim());
  const keys = heads.map((h) => HEAD[h] || HEAD[h.toLowerCase()] || '');
  const unknownHeads = heads.filter((_, i) => !keys[i]);
  const rows = lines.slice(1, 1001).map((l) => {
    const cells = splitCsvLine(l), o: any = {};
    keys.forEach((k, i) => {
      if (!k) return;
      if (k === 'latlng') { const [a, b] = String(cells[i] || '').split(/[,\s]+/); o.lat = a; o.lng = b; }
      else o[k] = cells[i];
    });
    return o;
  });
  return { rows, unknownHeads };
}
