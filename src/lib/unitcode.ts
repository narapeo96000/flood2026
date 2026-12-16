/* รหัสหน่วยงานอัตโนมัติ: ประเภท-เลขลำดับ 5 หลัก เช่น SCH-00001 (ใช้เมื่อหน่วยงานไม่มีรหัสจริง) */
export const UNIT_PREFIX: Record<string, string> = {
  'โรงเรียน': 'SCH', 'ศพด.': 'CDC', 'ปอเนาะ': 'PON', 'ตาดีกา': 'TDK', 'วัด': 'WAT', 'มัสยิด': 'MSY',
};
export const prefixOf = (placeType: string) => UNIT_PREFIX[placeType] || 'UNT';
const pad = (n: number) => String(n).padStart(5, '0');

/** เลขลำดับสูงสุดที่ใช้แล้วของแต่ละ prefix */
async function maxByPrefix(db: D1Database): Promise<Map<string, number>> {
  const { results } = await db.prepare("SELECT school_code FROM schools WHERE school_code GLOB '[A-Z][A-Z][A-Z]-[0-9][0-9][0-9][0-9][0-9]*'").all<{ school_code: string }>();
  const m = new Map<string, number>();
  for (const r of results) {
    const x = /^([A-Z]{3})-(\d+)$/.exec(r.school_code || '');
    if (x) m.set(x[1], Math.max(m.get(x[1]) || 0, Number(x[2])));
  }
  return m;
}

/** รหัสถัดไปของประเภทนี้ (ไม่จองไว้ — ตอนบันทึกจะคำนวณใหม่เมื่อซ้ำ) */
export async function nextUnitCode(db: D1Database, placeType: string): Promise<string> {
  const p = prefixOf(placeType);
  const m = await maxByPrefix(db);
  return `${p}-${pad((m.get(p) || 0) + 1)}`;
}

/** ใส่รหัสอัตโนมัติให้ทุกหน่วยงานที่ยังไม่มีรหัส คืนจำนวนที่เติม */
export async function fillMissingCodes(db: D1Database): Promise<number> {
  const { results } = await db
    .prepare("SELECT id, place_type FROM schools WHERE school_code IS NULL OR school_code = '' ORDER BY place_type, name, district, id")
    .all<{ id: string; place_type: string }>();
  if (!results.length) return 0;
  const m = await maxByPrefix(db);
  const stmts: D1PreparedStatement[] = [];
  for (const r of results) {
    const p = prefixOf(r.place_type);
    const n = (m.get(p) || 0) + 1;
    m.set(p, n);
    stmts.push(db.prepare('UPDATE schools SET school_code = ? WHERE id = ?').bind(`${p}-${pad(n)}`, r.id));
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return results.length;
}

/** หาหน่วยงานซ้ำ: ประเภท+ชื่อ+อำเภอ เดียวกัน (ตัดคำนำหน้า/ช่องว่าง) */
export const nameKey = (name: unknown) => String(name ?? '').replace(/^\s*(โรงเรียน|รร\.?)\s*/, '').replace(/\s+/g, '').toLowerCase();
export const distKey = (d: unknown) => String(d ?? '').replace(/^(อ\.|อำเภอ)\s*/, '').trim();

export async function findDuplicateName(db: D1Database, placeType: string, name: string, district: string, exceptId = '') {
  const { results } = await db
    .prepare('SELECT id, name, school_code, district FROM schools WHERE place_type = ? AND id <> ?')
    .bind(placeType, exceptId)
    .all<{ id: string; name: string; school_code: string | null; district: string | null }>();
  const k = nameKey(name), d = distKey(district);
  return results.find((r) => nameKey(r.name) === k && distKey(r.district) === d) || null;
}
