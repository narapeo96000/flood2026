/* ทะเบียนสถานศึกษา: นำเข้า CSV และสร้างจากรายงานเดิม (admin เท่านั้น) */
import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { audit, requireRole } from '../lib/auth';
import { PLACE_TYPES, normSchoolCode } from '../rpc/core';
import { fillMissingCodes } from '../lib/unitcode';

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
            (SELECT COUNT(*) FROM reports) AS reports,
            (SELECT SUM(students) FROM schools WHERE active = 1) AS students,
            (SELECT value FROM settings WHERE key = 'gdcatalog_schools_synced') AS gdcatalog,
            (SELECT value FROM settings WHERE key = 'gdcatalog_mosques_synced') AS gdcatalog_mosques`
  ).first<any>();
  const { results: byType } = await c.env.DB.prepare('SELECT place_type, COUNT(*) AS n FROM schools WHERE active = 1 GROUP BY place_type').all();
  const j = (v: any) => (v ? JSON.parse(v) : null);
  return c.json({ ...s, gdcatalog: j(s?.gdcatalog), gdcatalog_mosques: j(s?.gdcatalog_mosques), byType });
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
  const existing = (await db.prepare('SELECT id, school_code, name, district, place_type FROM schools').all<any>()).results;
  const byCode = new Map(existing.filter((s) => s.school_code).map((s) => [s.school_code, s.id]));
  // ชื่อ+อำเภอ จับคู่เฉพาะประเภทเดียวกัน (โรงเรียนกับมัสยิดชื่อซ้ำกันได้)
  const byName = new Map(existing.map((s) => [(s.place_type || 'โรงเรียน') + '|' + s.name + '|' + (s.district || ''), s.id]));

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
    const affFinal = aff || (pt === 'ปอเนาะ' || pt === 'ตาดีกา' ? 'สช. (นอกระบบ)' : pt === 'ศพด.' ? 'ศพด.' : null);
    const lat = Number(get(r, 'lat')), lng = Number(get(r, 'lng'));
    const okLL = lat >= 5 && lat <= 21 && lng >= 97 && lng <= 106;
    const address = get(r, 'address').slice(0, 300) || null;
    const id = (code && byCode.get(code)) || byName.get(pt + '|' + name + '|' + (district || ''));
    if (id) {
      stmts.push(db.prepare(
        `UPDATE schools SET name = ?, school_code = COALESCE(?, school_code), district = COALESCE(?, district),
           affiliation_id = COALESCE(?, affiliation_id), place_type = ?, lat = COALESCE(?, lat), lng = COALESCE(?, lng),
           address = COALESCE(?, address), active = 1 WHERE id = ?`
      ).bind(name, code, district, affFinal, pt, okLL ? lat : null, okLL ? lng : null, address, id));
      updated++;
    } else {
      const nid = crypto.randomUUID();
      stmts.push(db.prepare(
        `INSERT INTO schools (id, name, school_code, place_type, affiliation_id, province, district, address, lat, lng, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      ).bind(nid, name, code, pt, affFinal, c.env.DEFAULT_PROVINCE, district, address, okLL ? lat : null, okLL ? lng : null));
      if (code) byCode.set(code, nid);
      byName.set(pt + '|' + name + '|' + (district || ''), nid);
      added++;
    }
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  const linked = (await linkReports(db)) + (await linkByName(db));
  const coded = await fillMissingCodes(db);
  await audit(db, c.get('session').uid, 'schools_import', '', { added, updated, skipped, coded });
  return c.json({ ok: true, added, updated, skipped, linked, errors, coded });
});

/* ---------- ดึงจาก GD-Catalog จังหวัดนราธิวาส (ชุดข้อมูล "จำนวนนักเรียนรายสถานศึกษา") ---------- */
const GDC_BASE = 'https://narathiwat.gdcatalog.go.th';
const GDC_DATASET = '215';

/** ชื่อสถานศึกษาสำหรับจับคู่: ตัดคำนำหน้า โรงเรียน/รร. และช่องว่าง */
export const schoolKey = (name: unknown, district: unknown) =>
  String(name ?? '').replace(/^\s*(โรงเรียน|รร\.?)\s*/, '').replace(/\s+/g, '').toLowerCase() + '|' +
  String(district ?? '').replace(/^(อ\.|อำเภอ)\s*/, '').trim();

/** หน่วยงาน/สังกัดใน GD-Catalog → affiliations.id ในระบบ */
export function gdcAffiliation(group: string, agency: string, name: string): string {
  const m = agency.match(/สพป\.?\s*นธ\.?\s*(?:เขต)?\s*([123])/);
  if (m) return 'สพป.นธ ' + m[1];
  if (/สพม/.test(agency)) return 'สพม.นธ';
  if (/สำนักบริหารงานการศึกษา|การศึกษาพิเศษ|สศศ/.test(agency)) return 'สศศ.'; // ศูนย์การศึกษาพิเศษ / ราชประชานุเคราะห์
  if (group === 'สช.') return 'สช. (ในระบบ)';
  if (group === 'กรมส่งเสริมการปกครองท้องถิ่น' || group === 'มท.') return /^ศพด/.test(name) ? 'ศพด.' : 'อปท./เทศบาล';
  if (['สกร.', 'อว.', 'ตร.', 'สอศ.'].includes(group)) return group;
  return 'อื่นๆ';
}

schools.post('/gdcatalog', async (c) => {
  const db = c.env.DB;
  // หา URL ไฟล์ CSV ล่าสุดของชุดข้อมูล (รับเฉพาะโดเมน gdcatalog ของจังหวัด)
  const pkg = await fetch(`${GDC_BASE}/api/3/action/package_show?id=${GDC_DATASET}`).then((r) => (r.ok ? r.json<any>() : null)).catch(() => null);
  const res = pkg?.result?.resources?.find((r: any) => String(r.format).toUpperCase() === 'CSV');
  const url = String(res?.url || '');
  if (!url.startsWith(GDC_BASE + '/')) return c.json({ message: 'ไม่พบไฟล์ CSV ใน GD-Catalog (ระบบต้นทางอาจขัดข้อง ลองใหม่ภายหลัง)' }, 502);
  const csvRes = await fetch(url).catch(() => null);
  if (!csvRes || !csvRes.ok) return c.json({ message: 'ดาวน์โหลดไฟล์จาก GD-Catalog ไม่สำเร็จ' }, 502);
  const rows = parseCsv(await csvRes.text());
  const head = rows[0]?.map((h) => h.trim()) || [];
  const col = (n: string) => head.indexOf(n);
  const iYear = col('ปี'), iGroup = col('สังกัด'), iAgency = col('หน่วยงาน'), iName = col('สถานศึกษา'), iDist = col('อำเภอ'), iStu = col('จำนวนนักเรียน');
  if (iName < 0 || iDist < 0) return c.json({ message: 'รูปแบบไฟล์ GD-Catalog เปลี่ยนไป (ไม่พบคอลัมน์ สถานศึกษา/อำเภอ)' }, 502);

  // จับคู่เฉพาะโรงเรียน/ศพด. — มัสยิดที่ชื่อเดียวกับโรงเรียน (เช่น "บ้านโคกศิลา") ต้องไม่ถูกแปลงเป็นโรงเรียน
  const existing = (await db.prepare("SELECT id, name, district FROM schools WHERE place_type IN ('โรงเรียน', 'ศพด.')").all<any>()).results;
  const byKey = new Map(existing.map((s) => [schoolKey(s.name, s.district), s.id]));
  const stmts: D1PreparedStatement[] = [];
  let added = 0, updated = 0, skipped = 0, year = '';
  for (const r of rows.slice(1)) {
    const name = (r[iName] || '').trim().slice(0, 200);
    const district = (r[iDist] || '').trim().slice(0, 100);
    if (!name || !district) { skipped++; continue; }
    const aff = gdcAffiliation((r[iGroup] || '').trim(), (r[iAgency] || '').trim(), name);
    const pt = /^ศพด/.test(name) ? 'ศพด.' : 'โรงเรียน';
    const stu = /^\d+$/.test((r[iStu] || '').trim()) ? Number(r[iStu]) : null;
    year = (r[iYear] || '').trim() || year;
    const key = schoolKey(name, district);
    const id = byKey.get(key);
    if (id) {
      // ไม่ทับรหัส/พิกัด/ที่อยู่ที่เติมไว้ในระบบ
      stmts.push(db.prepare(
        `UPDATE schools SET affiliation_id = ?, place_type = ?, district = ?, students = ?, data_year = ?, source = COALESCE(source, 'gdcatalog'), active = 1 WHERE id = ?`
      ).bind(aff, pt, district, stu, year || null, id));
      updated++;
    } else {
      const nid = crypto.randomUUID();
      stmts.push(db.prepare(
        `INSERT INTO schools (id, name, place_type, affiliation_id, province, district, students, data_year, source, active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'gdcatalog', 1)`
      ).bind(nid, name, pt, aff, c.env.DEFAULT_PROVINCE, district, stu, year || null));
      byKey.set(key, nid);
      added++;
    }
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  const linked = await linkByName(db);
  await setSetting(db, 'gdcatalog_schools_synced', JSON.stringify({ at: new Date().toISOString(), year, added, updated }));
  const coded = await fillMissingCodes(db);
  await audit(db, c.get('session').uid, 'schools_gdcatalog', '', { year, added, updated, skipped, linked, coded });
  return c.json({ ok: true, year, added, updated, skipped, linked, coded });
});

/* ---------- ทะเบียนมัสยิด: GD-Catalog ชุดข้อมูล 14_50 "รายชื่อมัสยิด" (ที่ทำการปกครองจังหวัดนราธิวาส) ---------- */
schools.post('/gdcatalog-mosques', async (c) => {
  const db = c.env.DB;
  const pkg = await fetch(`${GDC_BASE}/api/3/action/package_show?id=14_50`).then((r) => (r.ok ? r.json<any>() : null)).catch(() => null);
  const res = pkg?.result?.resources?.find((r: any) => String(r.format).toUpperCase() === 'CSV');
  const url = String(res?.url || '');
  if (!url.startsWith(GDC_BASE + '/')) return c.json({ message: 'ไม่พบไฟล์ CSV ใน GD-Catalog (ระบบต้นทางอาจขัดข้อง ลองใหม่ภายหลัง)' }, 502);
  const csvRes = await fetch(url).catch(() => null);
  if (!csvRes || !csvRes.ok) return c.json({ message: 'ดาวน์โหลดไฟล์จาก GD-Catalog ไม่สำเร็จ' }, 502);
  const rows = parseCsv(await csvRes.text());
  const head = rows[0]?.map((h) => h.trim()) || [];
  const col = (n: string) => head.indexOf(n);
  const iReg = col('ทะเบียนเลขที่'), iDist = col('อำเภอ'), iSub = col('ตำบล'), iName = col('ชื่อมัสยิด'), iAddr = col('ที่อยู่'), iLat = col('ละติจูด');
  const iLng = col('ลองติจูด') >= 0 ? col('ลองติจูด') : col('ลองจิจูด');
  if (iName < 0 || iDist < 0) return c.json({ message: 'รูปแบบไฟล์ GD-Catalog เปลี่ยนไป (ไม่พบคอลัมน์ ชื่อมัสยิด/อำเภอ)' }, 502);

  const existing = (await db.prepare("SELECT id, name, district, school_code FROM schools WHERE place_type = 'มัสยิด'").all<any>()).results;
  // ต้นทาง: เลขทะเบียนซ้ำข้ามอำเภอได้ และชื่อมัสยิดซ้ำในอำเภอเดียวกันได้ → ระบุตัวตนด้วย เลขทะเบียน+ชื่อ+อำเภอ
  const ident = (code: string | null, name: string, district: string) => (code || '') + '#' + schoolKey(name, district);
  const byIdent = new Map(existing.filter((s) => s.school_code).map((s) => [ident(s.school_code, s.name, s.district), s.id]));
  const noCode = new Map(existing.filter((s) => !s.school_code).map((s) => [schoolKey(s.name, s.district), s.id]));   // แถวที่สร้างจากรายงาน
  const stmtsSeen = new Set<string>();
  const stmts: D1PreparedStatement[] = [];
  let added = 0, updated = 0, skipped = 0;
  // ต้นทางมีเลขทะเบียนซ้ำข้ามอำเภอ แต่ school_code ต้องไม่ซ้ำ → รายการแรกใช้เลขเดิม รายการถัดไป (ตามลำดับต้นทาง) ต่อท้าย -2, -3
  const codeSeen = new Map<string, Map<string, string>>();
  const codeFor = (raw: string, name: string, district: string) => {
    const base = normSchoolCode(raw.replace(/\//g, '-')).slice(0, 16);   // ทะเบียนเลขที่ 628/255 → 628-255
    if (!base) return null;
    const m = codeSeen.get(base) || new Map<string, string>();
    codeSeen.set(base, m);
    const k = schoolKey(name, district);
    if (!m.has(k)) m.set(k, m.size ? `${base}-${m.size + 1}` : base);
    return m.get(k)!;
  };
  for (const r of rows.slice(1)) {
    const name = (r[iName] || '').trim().slice(0, 200);
    const district = (r[iDist] || '').trim().slice(0, 100);
    if (!name || !district) { skipped++; continue; }
    const code = codeFor(String(r[iReg] || ''), name, district);
    const sub = (r[iSub] || '').trim();
    const address = ((r[iAddr] || '').replace(/\s+/g, ' ').trim() || (sub ? 'ต.' + sub : '')).slice(0, 300) || null;
    const lat = Number(r[iLat]), lng = Number(r[iLng]);
    const okLL = lat >= 5 && lat <= 7.5 && lng >= 100.5 && lng <= 102.5;   // กรอบจังหวัดนราธิวาสโดยประมาณ
    const key = ident(code, name, district);
    let id = byIdent.get(key);
    if (!id) {   // แถวที่สร้างจากรายงาน (ยังไม่มีเลขทะเบียน) ชื่อ+อำเภอตรงกัน → เติมเลขทะเบียนให้
      const nk = schoolKey(name, district);
      id = noCode.get(nk);
      if (id) { noCode.delete(nk); byIdent.set(key, id); }
    }
    if (id && stmtsSeen.has(id)) { skipped++; continue; }   // แถวซ้ำทุกช่องในต้นทาง
    if (id) {
      stmtsSeen.add(id);
      stmts.push(db.prepare(
        `UPDATE schools SET name = ?, school_code = COALESCE(school_code, ?), district = ?, address = COALESCE(address, ?),
           lat = COALESCE(lat, ?), lng = COALESCE(lng, ?), source = COALESCE(source, 'gdcatalog'), active = 1 WHERE id = ?`
      ).bind(name, code, district, address, okLL ? lat : null, okLL ? lng : null, id));
      updated++;
    } else {
      const nid = crypto.randomUUID();
      stmts.push(db.prepare(
        `INSERT INTO schools (id, name, school_code, place_type, province, district, address, lat, lng, source, active)
         VALUES (?, ?, ?, 'มัสยิด', ?, ?, ?, ?, ?, 'gdcatalog', 1)`
      ).bind(nid, name, code, c.env.DEFAULT_PROVINCE, district, address, okLL ? lat : null, okLL ? lng : null));
      byIdent.set(key, nid);
      stmtsSeen.add(nid);
      added++;
    }
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  const linked = await linkByName(db);
  await setSetting(db, 'gdcatalog_mosques_synced', JSON.stringify({ at: new Date().toISOString(), added, updated }));
  const coded = await fillMissingCodes(db);
  await audit(db, c.get('session').uid, 'mosques_gdcatalog', '', { added, updated, skipped, linked, coded });
  return c.json({ ok: true, added, updated, skipped, linked, coded });
});

/** ผูกรายงานที่ยังไม่ผูก ด้วยชื่อ (ตัดคำว่า โรงเรียน) + อำเภอ */
async function linkByName(db: D1Database) {
  const [{ results: sc }, { results: rp }] = await Promise.all([
    db.prepare('SELECT id, name, district, place_type FROM schools').all<any>(),
    db.prepare("SELECT id, school_name, district, place_type FROM reports WHERE (school_id IS NULL OR school_id = '') AND school_name IS NOT NULL AND school_name <> ''").all<any>(),
  ]);
  // จับคู่เฉพาะประเภทเดียวกัน (โรงเรียนกับมัสยิดอาจชื่อคล้ายกัน)
  const pt = (v: unknown) => (PLACE_TYPES.includes(String(v || '')) ? String(v) : 'โรงเรียน');
  const byKey = new Map(sc.map((s) => [pt(s.place_type) + '#' + schoolKey(s.name, s.district), s.id]));
  const stmts = rp
    .map((r) => [r.id, byKey.get(pt(r.place_type) + '#' + schoolKey(r.school_name, r.district))])
    .filter(([, sid]) => sid)
    .map(([rid, sid]) => db.prepare('UPDATE reports SET school_id = ? WHERE id = ?').bind(sid, rid));
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return stmts.length;
}

async function setSetting(db: D1Database, key: string, value: string) {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, value).run();
}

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
  const linked = (await linkReports(db)) + (await linkByName(db));
  const coded = await fillMissingCodes(db);
  await audit(db, c.get('session').uid, 'schools_from_reports', '', { added, coded });
  return c.json({ ok: true, added, linked, coded });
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
