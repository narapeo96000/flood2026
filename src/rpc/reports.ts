/* รายงานน้ำท่วม ความเสียหาย และรูปภาพ (ReportService.gs + DamageService.gs) */
import {
  type Ctx, type S, PLACE_TYPES, DEFAULT_PLACE_TYPE, REPORT_STATUSES, SCHOOL_STATUS_VALUES, WORSHIP_STATUS_VALUES,
  PUBLIC_CAN_REPORT, addNotification, affOf, assertReportAccess, blank, canApprove, canDelete, canReadReport, creatorId, fail, getReportRaw, isReligious, loadReports,
  norm, normSchoolCode, parseCoords, placeTypeOf, r2, rateTake, reportToClient, requireAuth, statusOf,
  statusValuesFor, str, toNum, todayTH, validDate, ymd,
} from './core';

import { audit } from '../lib/auth';
import { enqueuePush, processPushJobs } from '../lib/push';
import { findDuplicateName, nextUnitCode } from '../lib/unitcode';

const MAX_IMAGES_PER_REPORT = 20;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const PUBLIC_REPORTS_PER_HOUR = 10;
const PUBLIC_REPORTS_GLOBAL_PER_HOUR = 120;
const PUBLIC_UPLOAD_MB_PER_HOUR = 300;
const PUBLIC_MAX_IMAGES_PER_REPORT = 5;
const MAX_DELETE_PER_CALL = 200;
const MAX_DAMAGE_ITEMS = 200;

const hourKey = () => new Date().toISOString().slice(0, 13);

/* ---------------- ตรวจข้อมูล ---------------- */

function sanitizeReport(data: any, partial: boolean) {
  data = data || {};
  const out: Record<string, any> = {};
  let err: string | null = null;
  const has = (k: string) => !partial || data[k] !== undefined;

  const STR: Record<string, number> = {
    school_name: 200, province: 100, district: 100, flood_cause: 100, affiliation: 100,
    description: 2000, reporter_name: 100, village: 100, moo: 10, subdistrict: 100,
  };
  for (const k of Object.keys(STR)) if (has(k)) out[k] = str(data[k], STR[k]);
  if (has('reporter_phone')) out.reporter_phone = norm(data.reporter_phone).replace(/[^\d+\-\s]/g, '').slice(0, 20);

  const NUM: Record<string, [number, number, boolean]> = {
    water_level_cm: [0, 2000, true], flood_area_rai: [0, 1e6, false], affected_rooms: [0, 1e4, true],
    affected_students: [0, 1e6, true], affected_staff: [0, 1e5, true],
  };
  for (const k of Object.keys(NUM)) {
    if (!has(k)) continue;
    const n = toNum(data[k], NUM[k][0], NUM[k][1]);
    out[k] = NUM[k][2] ? Math.round(n) : r2(n);
  }
  for (const k of ['report_date', 'flood_start', 'flood_end']) {
    if (!has(k)) continue;
    const v = validDate(data[k]);
    if (v === null) err = 'รูปแบบวันที่ไม่ถูกต้อง';
    else out[k] = v;
  }
  if (out.flood_start && out.flood_end && out.flood_end < out.flood_start) err = 'วันสิ้นสุดน้ำท่วมต้องไม่ก่อนวันเริ่ม';
  if (out.report_date && out.report_date > todayTH(1)) err = 'วันที่รายงานต้องไม่เป็นวันในอนาคต';
  if (out.flood_start && out.flood_start > todayTH(1)) err = 'วันเริ่มน้ำท่วมต้องไม่เป็นวันในอนาคต';
  if (!partial && out.report_date && out.report_date < todayTH(-366)) err = 'วันที่รายงานย้อนหลังเกิน 1 ปี กรุณาตรวจสอบปี พ.ศ./ค.ศ.';

  if (has('school_id')) out.school_id = norm(data.school_id).slice(0, 64);
  if (has('place_type')) {
    const pt = norm(data.place_type) || DEFAULT_PLACE_TYPE;
    if (!PLACE_TYPES.includes(pt)) err = 'ประเภทหน่วยงานไม่ถูกต้อง';
    else out.place_type = pt;
  }
  if (has('teaching_status')) {
    const ts = norm(data.teaching_status);
    if (ts && !SCHOOL_STATUS_VALUES.includes(ts) && !WORSHIP_STATUS_VALUES.includes(ts)) err = 'สถานะไม่ถูกต้อง';
    else out.teaching_status = ts;
  }
  if (has('school_code')) out.school_code = normSchoolCode(data.school_code);
  if (has('lat') || has('lng')) {
    const c = parseCoords(data.lat, data.lng);
    if (c.error) err = c.error;
    else if (c.empty) { out.lat = ''; out.lng = ''; }
    else { out.lat = c.lat; out.lng = c.lng; }
  }
  return { values: out, error: err };
}

/** เติมข้อมูลจากทะเบียน (school_id ก่อน แล้วค่อยรหัส) เฉพาะเมื่อประเภทตรงกัน */
async function applySchool(ctx: Ctx, v: Record<string, any>) {
  let sc: any = null;
  if (v.school_id) sc = await ctx.db.prepare('SELECT * FROM schools WHERE id = ?').bind(v.school_id).first();
  if (!sc && v.school_code) sc = await ctx.db.prepare('SELECT * FROM schools WHERE school_code = ?').bind(normSchoolCode(v.school_code)).first();
  if (sc && v.place_type !== undefined && placeTypeOf(sc) !== placeTypeOf(v)) sc = null;
  if (!sc) {
    if (v.school_id !== undefined) v.school_id = '';
    return null;
  }
  v.school_id = String(sc.id);
  v.school_name = str(sc.name, 200);
  v.province = str(sc.province, 100);
  v.district = str(sc.district, 100);
  const code = normSchoolCode(sc.school_code);
  if (code) v.school_code = code;
  v.place_type = placeTypeOf(sc);
  if (!v.affiliation && sc.affiliation_id) v.affiliation = sc.affiliation_id;
  return sc;
}

/** หน่วยงานที่กรอกในรายงานแต่ไม่อยู่ในทะเบียน: ผูกกับชื่อเดียวกันในอำเภอเดียวกัน ถ้าไม่มีให้สร้างใหม่ + รหัสอัตโนมัติ */
async function ensureUnit(ctx: Ctx, s: S, v: Record<string, any>) {
  const pt = placeTypeOf(v);
  const name = str(v.school_name, 200);
  const dup = await findDuplicateName(ctx.db, pt, name, str(v.district, 100));
  if (dup) {
    const sc = await ctx.db.prepare('SELECT * FROM schools WHERE id = ?').bind(dup.id).first<any>();
    if (sc) { v.school_id = String(sc.id); v.school_code = normSchoolCode(sc.school_code) || v.school_code || ''; }
    return;
  }
  let code = normSchoolCode(v.school_code);
  if (code && (await ctx.db.prepare('SELECT 1 FROM schools WHERE school_code = ?').bind(code).first())) code = '';   // รหัสที่พิมพ์มาซ้ำกับหน่วยงานอื่น
  if (!code) code = await nextUnitCode(ctx.db, pt);
  const id = crypto.randomUUID();
  const lat = typeof v.lat === 'number' ? v.lat : null, lng = typeof v.lng === 'number' ? v.lng : null;
  await ctx.db
    .prepare('INSERT INTO schools (id, name, school_code, place_type, province, district, lat, lng, source, created_by, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)')
    .bind(id, name, code, pt, str(v.province, 100) || ctx.env.DEFAULT_PROVINCE, str(v.district, 100) || null, lat, lng, 'report', s.userId)
    .run();
  v.school_id = id;
  v.school_code = code;
}

/** เข้าคิว Web Push แจ้งรายงานน้ำท่วม (ล้มเหลวไม่กระทบการบันทึกรายงาน) */
async function pushReport(ctx: Ctx, reportId: string, stage: 'new' | 'approved', r: Record<string, any>) {
  try {
    const district = norm(r.district);
    const payload = {
      title: stage === 'new' ? '🌊 รายงานน้ำท่วมใหม่ (รอยืนยัน)' : '✅ รายงานน้ำท่วมยืนยันแล้ว',
      body: `${placeTypeOf(r)} ${norm(r.school_name) || '-'}${district ? ' อ.' + district.replace(/^(อ\.|อำเภอ)\s*/, '') : ''} · ระดับน้ำ ${Number(r.water_level_cm) || 0} ซม.`,
      url: stage === 'new' ? '/report' : '/#report',
      tag: 'rp' + reportId.replace(/-/g, '').slice(0, 20) + (stage === 'new' ? 'n' : 'a'),
      reportId, stage,
    };
    await enqueuePush(ctx.env, 'report', payload, district ? [district.replace(/^(อ\.|อำเภอ)\s*/, '')] : []);
    ctx.waitUntil(processPushJobs(ctx.env));
  } catch (e) {
    console.error('report_push', e);
  }
}

const nul = (v: unknown) => (v === '' || v === undefined ? null : v);

/* ---------------- อ่านรายงาน ---------------- */

export async function getReports(ctx: Ctx, token: unknown, filters: any) {
  const s = await requireAuth(ctx, token);
  return filterReports(s, await loadReports(ctx.db), filters).map((r) => reportToClient(s, r));
}

export function filterReports(s: S, all: any[], filters: any) {
  const f = filters || {};
  let list = all.filter((r) => canReadReport(s, r));
  if (f.province) { const p = norm(f.province); list = list.filter((r) => norm(r.province) === p); }
  if (f.district) { const d = norm(f.district); list = list.filter((r) => norm(r.district) === d); }
  if (f.status) { const st = norm(f.status); list = list.filter((r) => norm(r.status) === st); }
  if (f.affiliation) { const af = norm(f.affiliation); list = list.filter((r) => affOf(r) === af); }
  if (f.place_type) { const pf = norm(f.place_type); list = list.filter((r) => placeTypeOf(r) === pf); }
  const from = validDate(f.dateFrom), to = validDate(f.dateTo);
  if (from) list = list.filter((r) => { const x = ymd(r.report_date); return x && x >= from; });
  if (to) list = list.filter((r) => { const x = ymd(r.report_date); return x && x <= to; });
  if (f.search) {
    const q = norm(f.search).toLowerCase().slice(0, 100);
    list = list.filter((r) => norm(r.school_name).toLowerCase().includes(q) || norm(r.description).toLowerCase().includes(q));
  }
  return list.sort((a, b) => (new Date(b.created_at || 0).getTime() || 0) - (new Date(a.created_at || 0).getTime() || 0));
}

export async function getReport(ctx: Ctx, token: unknown, reportId: unknown) {
  const s = await requireAuth(ctx, token);
  const r = await getReportRaw(ctx.db, reportId);
  if (!r) return null;
  if (!canReadReport(s, r)) throw fail('ACCESS_DENIED');
  const o = reportToClient(s, r);
  o.images = await listImages(ctx, r.id);
  // รูปเดิมที่ยังอยู่ใน Google Drive (ยังไม่ได้ย้าย) — ลิงก์ให้ admin เปิดดู
  if (s.role === 'admin' && r.image_folder_id) o.legacy_images_url = 'https://drive.google.com/drive/folders/' + encodeURIComponent(r.image_folder_id);
  const { results } = await ctx.db.prepare('SELECT * FROM damages WHERE report_id = ? ORDER BY rowid').bind(r.id).all();
  o.damages = results.map(blank);
  return o;
}

/* ---------------- สร้าง / แก้ไข ---------------- */

export async function createReport(ctx: Ctx, token: unknown, data: any) {
  const s = await requireAuth(ctx, token);
  const isPublic = s.userId === 'public';
  if (isPublic && !PUBLIC_CAN_REPORT) throw fail('LOGIN_REQUIRED');
  if (isPublic) {
    if (!(await rateTake(ctx.db, 'rl_report:' + creatorId(s), 1, PUBLIC_REPORTS_PER_HOUR, 3600))) {
      return { success: false, message: 'ส่งรายงานบ่อยเกินไป กรุณาลองใหม่ภายหลัง' };
    }
    if (!(await rateTake(ctx.db, 'pub_reports:' + hourKey(), 1, PUBLIC_REPORTS_GLOBAL_PER_HOUR, 3700))) {
      console.warn('public report limit reached');
      return { success: false, message: 'มีการส่งรายงานจากผู้ใช้ทั่วไปจำนวนมากในขณะนี้ กรุณาลองใหม่ภายหลัง หรือเข้าสู่ระบบเพื่อรายงาน' };
    }
  }
  // กดบันทึกซ้ำ/ลองใหม่หลังสัญญาณหลุด: รหัสเดิม = รายงานเดิม ไม่สร้างซ้ำ
  const clientId = /^[0-9a-f-]{36}$/i.test(norm(data?.client_id)) ? norm(data.client_id) : null;
  const sameClient = async () => {
    const old = clientId ? await ctx.db.prepare('SELECT id, reporter_id FROM reports WHERE client_id = ?').bind(clientId).first<any>() : null;
    return old && norm(old.reporter_id) === creatorId(s) ? { success: true, reportId: String(old.id), duplicate: true } : null;
  };
  const dup = await sameClient();
  if (dup) return dup;
  const clean = sanitizeReport(data, false);
  if (clean.error) return { success: false, message: clean.error };
  const v = clean.values;
  await applySchool(ctx, v);
  if (!norm(v.school_name)) return { success: false, message: 'กรุณาระบุชื่อหน่วยงาน (' + placeTypeOf(v) + ')' };
  if (!v.school_id && !isPublic) await ensureUnit(ctx, s, v);   // ไม่พบในทะเบียน → เพิ่มให้ พร้อมรหัสอัตโนมัติ
  if (v.teaching_status && !statusValuesFor(v).includes(v.teaching_status)) {
    return { success: false, message: 'สถานะไม่ถูกต้องสำหรับ' + placeTypeOf(v) + ' (เลือกได้: ' + statusValuesFor(v).join(' / ') + ')' };
  }
  const religious = isReligious(v);
  if (!v.province) return { success: false, message: 'กรุณาระบุจังหวัด' };
  if ((isPublic || religious) && !v.reporter_name) return { success: false, message: 'กรุณาระบุชื่อผู้รายงาน' };

  const id = crypto.randomUUID();
  v.id = id;
  v.reporter_id = creatorId(s);
  v.reporter_name = isPublic || religious ? v.reporter_name : str(s.fullname, 100);
  if (!isPublic && !religious) v.reporter_phone = '';
  v.report_date = v.report_date || todayTH();
  v.status = 'pending';
  v.created_at = new Date().toISOString();
  if (v.school_id && !(await ctx.db.prepare('SELECT 1 FROM schools WHERE id = ?').bind(v.school_id).first())) v.school_id = '';

  if (clientId) v.client_id = clientId;

  const cols = Object.keys(v);
  const ins = await ctx.db
    .prepare(`INSERT INTO reports (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) ON CONFLICT DO NOTHING`)
    .bind(...cols.map((k) => nul(v[k])))
    .run();
  if (!ins.meta.changes) return (await sameClient()) || { success: false, message: 'บันทึกไม่สำเร็จ กรุณาลองใหม่' };
  await addNotification(ctx.db, 'new_report', 'รายงานใหม่จาก ' + (v.school_name || '-') + ' (' + v.province + ')', 'admin', v.province, id);
  await pushReport(ctx, id, 'new', v);
  return { success: true, reportId: id };
}

const EDITABLE = [
  'report_date', 'flood_start', 'flood_end', 'water_level_cm', 'flood_area_rai', 'affected_rooms', 'affected_students',
  'affected_staff', 'flood_cause', 'affiliation', 'description', 'school_id', 'school_name', 'province', 'district',
  'school_code', 'lat', 'lng', 'teaching_status', 'place_type', 'village', 'moo', 'subdistrict',
];

export async function updateReport(ctx: Ctx, token: unknown, reportId: unknown, data: any) {
  const s = await requireAuth(ctx, token);
  const cur = await assertReportAccess(ctx, s, reportId, 'write');
  const clean = sanitizeReport(data, true);
  if (clean.error) return { success: false, message: clean.error };
  const v = clean.values;
  delete v.reporter_name;
  delete v.reporter_phone;
  if (v.school_id !== undefined || v.school_code !== undefined) await applySchool(ctx, v);

  const row: Record<string, any> = { ...cur };
  for (const k of EDITABLE) if (v[k] !== undefined) row[k] = v[k];
  if (v.teaching_status && !statusValuesFor(row).includes(v.teaching_status)) {
    return { success: false, message: 'สถานะไม่ถูกต้องสำหรับ' + placeTypeOf(row) + ' (เลือกได้: ' + statusValuesFor(row).join(' / ') + ')' };
  }
  if (!statusOf(row)) row.teaching_status = '';
  if (row.flood_start && row.flood_end && ymd(row.flood_end) < ymd(row.flood_start)) {
    return { success: false, message: 'วันสิ้นสุดน้ำท่วมต้องไม่ก่อนวันเริ่ม' };
  }

  let resubmitted = false;
  if (s.role !== 'admin' && norm(cur.status) === 'rejected') {
    row.status = 'pending';
    row.approved_by = '';
    row.approved_at = '';
    resubmitted = true;
  }
  if (row.school_id && !(await ctx.db.prepare('SELECT 1 FROM schools WHERE id = ?').bind(row.school_id).first())) row.school_id = '';
  const cols = [...EDITABLE, 'status', 'approved_by', 'approved_at'];
  await ctx.db
    .prepare(`UPDATE reports SET ${cols.map((k) => k + ' = ?').join(', ')}, updated_at = ? WHERE id = ?`)
    .bind(...cols.map((k) => nul(row[k])), new Date().toISOString(), cur.id)
    .run();
  if (resubmitted) {
    await addNotification(ctx.db, 'resubmit', 'แก้ไขรายงานและส่งตรวจใหม่: ' + (norm(row.school_name) || '-'), 'admin', norm(row.province), cur.id);
  }
  return { success: true, resubmitted };
}

/* ---------------- ลบ / รับเรื่อง-ไม่รับ ---------------- */

export async function deleteReports(ctx: Ctx, token: unknown, ids: unknown) {
  const s = await requireAuth(ctx, token);
  const set = [...new Set((Array.isArray(ids) ? ids : [ids]).map(norm).filter(Boolean))];
  if (!set.length) return { success: false, message: 'ไม่ได้เลือกรายงาน' };
  if (set.length > MAX_DELETE_PER_CALL) return { success: false, message: 'ลบได้ครั้งละไม่เกิน ' + MAX_DELETE_PER_CALL + ' รายงาน' };
  if (s.role !== 'admin') {
    for (const id of set) {
      const r = await getReportRaw(ctx.db, id);
      if (r && !canDelete(s, r)) return { success: false, message: 'ลบได้เฉพาะรายงานในความรับผิดชอบที่ยังไม่รับเรื่อง' };
    }
  }
  let deleted = 0;
  for (let i = 0; i < set.length; i += 50) {
    const part = set.slice(i, i + 50);
    const q = part.map(() => '?').join(',');
    const { results: imgs } = await ctx.db.prepare(`SELECT r2_key FROM report_images WHERE report_id IN (${q})`).bind(...part).all<{ r2_key: string }>();
    if (imgs.length) await ctx.env.IMAGES.delete(imgs.map((x) => x.r2_key));
    const r = await ctx.db.batch([
      ctx.db.prepare(`DELETE FROM report_images WHERE report_id IN (${q})`).bind(...part),
      ctx.db.prepare(`DELETE FROM damages WHERE report_id IN (${q})`).bind(...part),
      ctx.db.prepare(`DELETE FROM notifications WHERE related_id IN (${q})`).bind(...part),
      ctx.db.prepare(`DELETE FROM reports WHERE id IN (${q})`).bind(...part),
    ]);
    deleted += r[3].meta.changes || 0;
  }
  await audit(ctx.db, s.userId, 'report_delete', set.join(',').slice(0, 500), { deleted });
  return { success: true, deleted };
}

export async function deleteReport(ctx: Ctx, token: unknown, reportId: unknown) {
  const res: any = await deleteReports(ctx, token, [reportId]);
  if (res.success && !res.deleted) return { success: false, message: 'ไม่พบรายงาน' };
  return res;
}

export async function approveReport(ctx: Ctx, token: unknown, reportId: unknown, status: unknown) {
  const s = await requireAuth(ctx, token);
  const st = norm(status);
  if (!REPORT_STATUSES.includes(st)) return { success: false, message: 'สถานะไม่ถูกต้อง' };
  const r = await getReportRaw(ctx.db, reportId);
  if (!r) return { success: false, message: 'ไม่พบรายงาน' };
  if (!canApprove(s, r)) return { success: false, message: 'รับเรื่องได้เฉพาะรายงานในพื้นที่รับผิดชอบ และต้องไม่ใช่รายงานที่ท่านบันทึกเอง' };
  await ctx.db
    .prepare('UPDATE reports SET status = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?')
    .bind(st, s.fullname, new Date().toISOString(), new Date().toISOString(), r.id)
    .run();
  // ทะเบียนยังไม่มีพิกัด → เติมจากรายงานที่ตรวจรับแล้ว (ไม่ทับค่าเดิม)
  if (st === 'approved' && r.school_id && typeof r.lat === 'number' && typeof r.lng === 'number' && r.lat && r.lng) {
    await ctx.db.prepare('UPDATE schools SET lat = ?, lng = ? WHERE id = ? AND (lat IS NULL OR lng IS NULL OR lat = 0 OR lng = 0)').bind(r.lat, r.lng, r.school_id).run();
  }
  if (st === 'approved' && norm(r.status) !== 'approved') await pushReport(ctx, String(r.id), 'approved', r);
  const rid = norm(r.reporter_id);
  if (rid && !rid.startsWith('public:') && st !== 'pending') {
    await addNotification(ctx.db, 'status_change', 'รายงานจาก ' + (norm(r.school_name) || '-') + ' ' + (st === 'approved' ? 'รับเรื่องแล้ว' : 'ไม่รับรายงาน'), 'reporter', '', r.id, rid);
  }
  return { success: true };
}

/* ---------------- รูปภาพ (R2) ---------------- */

async function listImages(ctx: Ctx, reportId: string) {
  const { results } = await ctx.db
    .prepare('SELECT id, name FROM report_images WHERE report_id = ? ORDER BY created_at')
    .bind(reportId)
    .all<{ id: string; name: string }>();
  return results.map((x) => ({ id: x.id, name: x.name || 'image', url: `${ctx.origin}/api/images/${x.id}` }));
}

function b64ToBytes(b64: string) {
  const bin = atob(b64.replace(/\s/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** ตรวจ magic bytes ให้ตรงกับชนิดไฟล์ที่อ้าง */
export function sniff(b: Uint8Array) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return '';
}

function safeFileName(name: unknown, ext: string) {
  const base = norm(name).replace(/\.[^.]*$/, '').replace(/[^\w฀-๿\- ]/g, '_').slice(0, 80) || 'image';
  return base + '.' + ext;
}

export async function uploadImages(ctx: Ctx, token: unknown, reportId: unknown, filesData: unknown) {
  const s = await requireAuth(ctx, token);
  const r = await assertReportAccess(ctx, s, reportId, 'write');
  if (!Array.isArray(filesData) || !filesData.length) return { success: true, images: [] };
  const isPublic = s.userId === 'public';
  const maxImg = isPublic ? PUBLIC_MAX_IMAGES_PER_REPORT : MAX_IMAGES_PER_REPORT;
  const existing = (await ctx.db.prepare('SELECT COUNT(*) AS n FROM report_images WHERE report_id = ?').bind(r.id).first<{ n: number }>())!.n;
  if (existing + filesData.length > maxImg) return { success: false, message: 'รายงานหนึ่งแนบรูปได้ไม่เกิน ' + maxImg + ' รูป' };

  const files: { bytes: Uint8Array; type: string; name: string }[] = [];
  for (const f of filesData as any[]) {
    const type = norm(f && f.type).toLowerCase();
    if (!ALLOWED_IMAGE_TYPES[type]) return { success: false, message: 'รองรับเฉพาะไฟล์ JPG, PNG, WEBP, GIF' };
    let bytes: Uint8Array;
    try { bytes = b64ToBytes(String((f && f.data) || '')); } catch { return { success: false, message: 'ไฟล์รูปเสียหาย' }; }
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return { success: false, message: 'รูปต้องมีขนาดไม่เกิน 5MB' };
    const real = sniff(bytes);
    if (!real) return { success: false, message: 'ไฟล์รูปเสียหาย' };
    files.push({ bytes, type: real, name: safeFileName(f.name, ALLOWED_IMAGE_TYPES[real]) });
  }
  if (isPublic) {
    const mb = Math.ceil(files.reduce((a, x) => a + x.bytes.length, 0) / 1048576);
    if (!(await rateTake(ctx.db, 'pub_upload_mb:' + hourKey(), mb, PUBLIC_UPLOAD_MB_PER_HOUR, 3700))) {
      console.warn('public upload limit reached');
      return { success: false, message: 'มีการอัปโหลดรูปจำนวนมากในขณะนี้ บันทึกรายงานแล้วแต่ยังไม่ได้แนบรูป กรุณาลองแนบรูปใหม่ภายหลัง' };
    }
  }
  const out: { name: string; url: string; id: string }[] = [];
  for (const f of files) {
    const id = crypto.randomUUID();
    const key = `img/${id}`;
    await ctx.env.IMAGES.put(key, f.bytes, {
      httpMetadata: { contentType: f.type, cacheControl: 'public, max-age=31536000, immutable' },
      customMetadata: { report: r.id },
    });
    await ctx.db
      .prepare('INSERT INTO report_images (id, report_id, r2_key, content_type, size, created_by, name) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, r.id, key, f.type, f.bytes.length, creatorId(s), f.name)
      .run();
    out.push({ name: f.name, url: `${ctx.origin}/api/images/${id}`, id });
  }
  return { success: true, images: out };
}

export async function deleteImage(ctx: Ctx, token: unknown, reportId: unknown, fileId: unknown) {
  const s = await requireAuth(ctx, token);
  const r = await assertReportAccess(ctx, s, reportId, 'write');
  const img = await ctx.db
    .prepare('SELECT id, r2_key FROM report_images WHERE id = ? AND report_id = ?')
    .bind(norm(fileId), r.id)
    .first<{ id: string; r2_key: string }>();
  if (!img) return { success: false, message: 'ไม่พบรูปภาพ' };
  await ctx.env.IMAGES.delete(img.r2_key);
  await ctx.db.prepare('DELETE FROM report_images WHERE id = ?').bind(img.id).run();
  return { success: true };
}

/* ---------------- ความเสียหาย ---------------- */

function sanitizeItems(items: unknown) {
  if (!Array.isArray(items)) return { error: 'รูปแบบข้อมูลไม่ถูกต้อง' };
  if (items.length > MAX_DAMAGE_ITEMS) return { error: 'บันทึกได้สูงสุด ' + MAX_DAMAGE_ITEMS + ' รายการ' };
  const out: any[] = [];
  for (const it0 of items) {
    const it = it0 || {};
    const name = str(it.item_name, 200);
    if (!name) continue;
    const qty = toNum(it.quantity, 0, 1e6);
    const price = toNum(it.unit_price, 0, 1e9);
    out.push({
      damage_type: str(it.damage_type, 100), item_name: name, quantity: qty, unit: str(it.unit, 50),
      unit_price: price, total_price: r2(qty * price), note: str(it.note, 500),
    });
  }
  return { items: out };
}

export async function getDamages(ctx: Ctx, token: unknown, reportId: unknown) {
  const s = await requireAuth(ctx, token);
  const r = await assertReportAccess(ctx, s, reportId, 'read');
  const { results } = await ctx.db.prepare('SELECT * FROM damages WHERE report_id = ? ORDER BY rowid').bind(r.id).all();
  return results.map(blank);
}

export async function saveDamages(ctx: Ctx, token: unknown, reportId: unknown, items: unknown) {
  const s = await requireAuth(ctx, token);
  const r = await assertReportAccess(ctx, s, reportId, 'write');
  const clean = sanitizeItems(items);
  if (clean.error) return { success: false, message: clean.error };
  const now = new Date().toISOString();
  const by = creatorId(s);
  const stmts = [ctx.db.prepare('DELETE FROM damages WHERE report_id = ?').bind(r.id)];
  for (const it of clean.items!) {
    stmts.push(
      ctx.db
        .prepare(
          `INSERT INTO damages (id, report_id, damage_type, item_name, quantity, unit, unit_price, total_price, note, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(crypto.randomUUID(), r.id, it.damage_type, it.item_name, it.quantity, it.unit, it.unit_price, it.total_price, it.note, by, now)
    );
  }
  await ctx.db.batch(stmts);
  return { success: true, count: clean.items!.length, total: r2(clean.items!.reduce((a, it) => a + it.total_price, 0)) };
}

export async function getDamagesSummary(ctx: Ctx, token: unknown, reportId: unknown) {
  const list: any[] = await getDamages(ctx, token, reportId);
  let total = 0;
  const byType: Record<string, number> = {};
  for (const d of list) {
    const t = parseFloat(d.total_price) || 0;
    total += t;
    const type = norm(d.damage_type) || 'อื่นๆ';
    byType[type] = r2((byType[type] || 0) + t);
  }
  return { total: r2(total), byType, count: list.length };
}
