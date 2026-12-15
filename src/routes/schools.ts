/* ทะเบียนสถานศึกษา: นำเข้า CSV และสร้างจากรายงานเดิม (admin เท่านั้น) */
import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { audit, requireRole } from '../lib/auth';
import { PLACE_TYPES, normSchoolCode } from '../rpc/core';

const schools = new Hono<AppEnv>();
schools.use('*', requireRole(['admin']));

/** CSV แบบมาตรฐาน (รองรับ "..." และ "" ภายในช่อง) */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

const COLS: Record<string, string[]> = {
  school_code: ['school_code', 'รหัส', 'รหัสสถานศึกษา', 'รหัสโรงเรียน', 'smis', 'code'],
  name: ['name', 'ชื่อ', 'ชื่อสถานศึกษา', 'ชื่อโรงเรียน', 'สถานศึกษา', 'โรงเรียน'],
  district: ['district', 'อำเภอ'],
  affiliation: ['affiliation', 'affiliation_id', 'สังกัด'],
  place_type: ['place_type', 'ประเภท'],
  lat: ['lat', 'latitude', 'ละติจูด'],
  lng: ['lng', 'lon', 'longitude', 'ลองจิจูด'],
  address: ['address', 'ที่อยู่'],
};

schools.get('/summary', async (c) => {
  const s = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM schools) AS total,
            (SELECT COUNT(*) FROM schools WHERE school_code IS NOT NULL AND school_code <> '') AS with_code,
            (SELECT COUNT(*) FROM reports WHERE school_id IS NOT NULL AND school_id <> '') AS linked_reports,
            (SELECT COUNT(*) FROM reports) AS reports`
  ).first();
  return c.json(s);
});

schools.post('/import', async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  const csv = String(b.csv || '');
  if (!csv || csv.length > 2_000_000) return c.json({ message: 'ไฟล์ว่างหรือใหญ่เกิน 2MB' }, 400);
  const rows = parseCsv(csv);
  if (rows.length < 2) return c.json({ message: 'ไม่พบข้อมูล (แถวแรกต้องเป็นหัวคอลัมน์)' }, 400);
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const idx: Record<string, number> = {};
  for (const [k, names] of Object.entries(COLS)) idx[k] = head.findIndex((h) => names.includes(h));
  if (idx.name < 0) return c.json({ message: 'ต้องมีคอลัมน์ "ชื่อสถานศึกษา" (name)' }, 400);

  const db = c.env.DB;
  const affs = (await db.prepare('SELECT id, name, short_name FROM affiliations').all<any>()).results;
  const affOf = (v: string) => {
    const x = v.trim();
    if (!x) return null;
    const a = affs.find((a) => a.id === x || a.short_name === x || a.name === x);
    return a ? a.id : null;
  };
  const existing = (await db.prepare('SELECT id, school_code, name, district FROM schools').all<any>()).results;
  const byCode = new Map(existing.filter((s) => s.school_code).map((s) => [s.school_code, s.id]));
  const byName = new Map(existing.map((s) => [s.name + '|' + (s.district || ''), s.id]));

  const get = (r: string[], k: string) => (idx[k] >= 0 ? String(r[idx[k]] ?? '').trim() : '');
  const stmts: D1PreparedStatement[] = [];
  let added = 0, updated = 0, skipped = 0;
  const errors: string[] = [];
  for (let i = 1; i < rows.length && i <= 5000; i++) {
    const r = rows[i];
    const name = get(r, 'name').slice(0, 200);
    if (!name) { skipped++; continue; }
    const code = normSchoolCode(get(r, 'school_code')) || null;
    const district = get(r, 'district').replace(/^อ\.|^อำเภอ/, '').trim().slice(0, 100) || null;
    const affRaw = get(r, 'affiliation');
    const aff = affOf(affRaw);
    if (affRaw && !aff && errors.length < 10) errors.push(`แถว ${i + 1}: ไม่รู้จักสังกัด "${affRaw.slice(0, 40)}"`);
    const pt = PLACE_TYPES.includes(get(r, 'place_type')) ? get(r, 'place_type') : 'โรงเรียน';
    const lat = Number(get(r, 'lat')), lng = Number(get(r, 'lng'));
    const okLL = lat >= 5 && lat <= 21 && lng >= 97 && lng <= 106;
    const address = get(r, 'address').slice(0, 300) || null;
    const id = (code && byCode.get(code)) || byName.get(name + '|' + (district || ''));
    if (id) {
      stmts.push(db.prepare(
        `UPDATE schools SET name = ?, school_code = COALESCE(?, school_code), district = COALESCE(?, district),
           affiliation_id = COALESCE(?, affiliation_id), place_type = ?, lat = COALESCE(?, lat), lng = COALESCE(?, lng),
           address = COALESCE(?, address), active = 1 WHERE id = ?`
      ).bind(name, code, district, aff, pt, okLL ? lat : null, okLL ? lng : null, address, id));
      updated++;
    } else {
      const nid = crypto.randomUUID();
      stmts.push(db.prepare(
        `INSERT INTO schools (id, name, school_code, place_type, affiliation_id, province, district, address, lat, lng, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).bind(nid, name, code, pt, aff, c.env.DEFAULT_PROVINCE, district, address, okLL ? lat : null, okLL ? lng : null));
      if (code) byCode.set(code, nid);
      byName.set(name + '|' + (district || ''), nid);
      added++;
    }
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  const linked = await linkReports(db);
  await audit(db, c.get('session').uid, 'schools_import', '', { added, updated, skipped });
  return c.json({ ok: true, added, updated, skipped, linked, errors });
});

/** สร้างทะเบียนจากรายงานเดิม (ชื่อ/รหัส/อำเภอ/สังกัด ที่ผู้รายงานกรอก) */
schools.post('/from-reports', async (c) => {
  const db = c.env.DB;
  const { results } = await db.prepare(
    `SELECT school_code, school_name, district, affiliation, place_type, AVG(lat) AS lat, AVG(lng) AS lng
     FROM reports WHERE (school_id IS NULL OR school_id = '') AND school_name IS NOT NULL AND school_name <> ''
     GROUP BY COALESCE(NULLIF(school_code, ''), school_name || '|' || COALESCE(district, ''))`
  ).all<any>();
  const affs = (await db.prepare('SELECT id FROM affiliations').all<{ id: string }>()).results.map((a) => a.id);
  let added = 0;
  for (const r of results) {
    const code = normSchoolCode(r.school_code) || null;
    const dup = code
      ? await db.prepare('SELECT id FROM schools WHERE school_code = ?').bind(code).first()
      : await db.prepare('SELECT id FROM schools WHERE name = ? AND COALESCE(district, \'\') = ?').bind(r.school_name, r.district || '').first();
    if (dup) continue;
    await db.prepare(
      `INSERT INTO schools (id, name, school_code, place_type, affiliation_id, province, district, lat, lng, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    ).bind(crypto.randomUUID(), String(r.school_name).slice(0, 200), code, PLACE_TYPES.includes(r.place_type) ? r.place_type : 'โรงเรียน',
      affs.includes(r.affiliation) ? r.affiliation : null, c.env.DEFAULT_PROVINCE, r.district || null, r.lat ?? null, r.lng ?? null).run();
    added++;
  }
  // ผูกรายงานที่ไม่มีรหัส ด้วยชื่อ+อำเภอ
  await db.prepare(
    `UPDATE reports SET school_id = (SELECT s.id FROM schools s WHERE s.name = reports.school_name AND COALESCE(s.district, '') = COALESCE(reports.district, '') LIMIT 1)
     WHERE (school_id IS NULL OR school_id = '') AND (school_code IS NULL OR school_code = '')`
  ).run();
  const linked = await linkReports(db);
  await audit(db, c.get('session').uid, 'schools_from_reports', '', { added });
  return c.json({ ok: true, added, linked });
});

/** ผูก reports.school_id และ users.school_id (ผู้ใช้ที่ลงทะเบียนพร้อมรหัส) จากรหัสสถานศึกษา */
async function linkReports(db: D1Database) {
  const r = await db.prepare(
    `UPDATE reports SET school_id = (SELECT s.id FROM schools s WHERE s.school_code = reports.school_code LIMIT 1)
     WHERE (school_id IS NULL OR school_id = '') AND school_code IS NOT NULL AND school_code <> ''
       AND EXISTS (SELECT 1 FROM schools s WHERE s.school_code = reports.school_code)`
  ).run();
  return r.meta.changes || 0;
}

export default schools;
