/* แดชบอร์ด กระดานสถานะ การแจ้งเตือน และการส่งออก (DashboardService.gs, StatusService.gs, ExportService.gs) */
import {
  type Ctx, type S, DEFAULT_PLACE_TYPE, PLACE_TYPES, PUBLIC_DASHBOARD, SCHOOL_STATUS_VALUES, SEVERE_CM, TEACHING_PLACE_TYPES,
  WORSHIP_STATUS_VALUES, affOf, canSeeReport, fail, floodStatusOf, hasTeaching, int, isOwner, isPublicVisible, loadDamages,
  loadReports, loadSchools, schoolsFor, norm, normSchoolCode, num, placeTypeOf, r2, requireAuth, requireRole, scopeReports, severityOf,
  statusOf, thDate, todayTH, ymd,
} from './core';
import { filterReports } from './reports';

/* ---------------- ข้อมูลพื้นฐานของแดชบอร์ด ---------------- */

function dashboardReports(s: S, all: any[], province: unknown, affiliation: unknown) {
  const isPublicView = s.userId === 'public' && PUBLIC_DASHBOARD;
  let list = isPublicView ? all.filter(isPublicVisible) : scopeReports(s, all);
  const p = norm(province);
  if (p) list = list.filter((r) => norm(r.province) === p);
  const a = norm(affiliation);
  if (a) list = list.filter((r) => affOf(r) === a);
  return list;
}

/** รายงานเก่ากว่านี้ไม่ถือเป็นสถานการณ์ปัจจุบัน (ต้องตรงกับข้อความบนหน้าจอ) */
export const CURRENT_DAYS = 30;
const MAX_PUBLIC_LATEST = 500;

/** รายงานล่าสุดของแต่ละหน่วยงาน (หน่วยงานเดียวรายงานหลายครั้ง นับครั้งเดียว) · ปกติไม่รวมฉบับที่ถูกปฏิเสธ */
export function latestPerUnit(reports: any[], withRejected = false) {
  const m = new Map<string, any>();
  const key = (r: any) =>
    norm(r.school_id) || normSchoolCode(r.school_code) ||
    (norm(r.school_name) ? [placeTypeOf(r), norm(r.school_name).toLowerCase(), norm(r.district)].join('|') : 'id:' + r.id);
  const at = (r: any) => ymd(r.report_date) + '|' + String(r.created_at || '');
  for (const r of reports) {
    if (!withRejected && norm(r.status) === 'rejected') continue;
    const k = key(r), old = m.get(k);
    if (!old || at(r) > at(old)) m.set(k, r);
  }
  return [...m.values()];
}
/** สถานการณ์ปัจจุบัน: รายงานล่าสุดของหน่วยงานที่ยังไม่สิ้นสุดน้ำท่วม และไม่เก่ากว่า 30 วัน */
export function currentReports(reports: any[]) {
  const from = todayTH(-CURRENT_DAYS), today = todayTH();
  return latestPerUnit(reports).filter((r) => {
    const end = ymd(r.flood_end);
    return ymd(r.report_date) >= from && !(end && end < today);
  });
}

function damageByReport(reports: any[], damages: any[]) {
  const ids = new Set(reports.map((r) => String(r.id)));
  const byId: Record<string, number> = {}, byType: Record<string, number> = {};
  let total = 0;
  for (const d of damages) {
    const rid = String(d.report_id);
    if (!ids.has(rid)) continue;
    const t = num(d.total_price);
    total += t;
    byId[rid] = (byId[rid] || 0) + t;
    const type = norm(d.damage_type) || 'อื่นๆ';
    byType[type] = (byType[type] || 0) + t;
  }
  return { byId, byType, total };
}

export async function getStats(ctx: Ctx, token: unknown, province: unknown, affiliation: unknown) {
  const s = await requireAuth(ctx, token);
  const [all, damages] = await Promise.all([loadReports(ctx.db), loadDamages(ctx.db)]);
  return computeStats(dashboardReports(s, all, province, affiliation), damages);
}

function computeStats(reports: any[], damages: any[]) {
  // จำนวนรายงาน/สถานะ = ทุกฉบับ · ผู้ได้รับผลกระทบ ระดับน้ำ การเรียน = สถานการณ์ปัจจุบัน · ความเสียหาย = ฉบับล่าสุดของแต่ละหน่วยงาน
  const latest = latestPerUnit(reports), current = currentReports(reports);
  const dmg = damageByReport(latest, damages);
  const counts: Record<string, number> = { pending: 0, approved: 0, rejected: 0 };
  const teach: Record<string, number> = { open: 0, closed: 0, online: 0, unknown: 0 };
  const TEACH_KEY: Record<string, string> = { 'เรียนปกติ': 'open', 'หยุดทำการสอน': 'closed', 'เรียนออนไลน์': 'online' };
  let totalStudents = 0, severe = 0, risk = 0;
  const byPlace: Record<string, number> = {};
  for (const t of PLACE_TYPES) byPlace[t] = 0;
  for (const r of reports) {
    const st = norm(r.status);
    if (counts[st] !== undefined) counts[st]++;
  }
  for (const r of current) {
    byPlace[placeTypeOf(r)]++;
    if (hasTeaching(r)) teach[TEACH_KEY[norm(r.teaching_status)] || 'unknown']++;
    if (hasTeaching(r)) totalStudents += int(r.affected_students);
    const sev = severityOf(r.water_level_cm);
    if (sev === 'severe') severe++;
    else if (sev === 'risk') risk++;
  }
  const top5 = latest
    .map((r) => ({
      school_name: norm(r.school_name), province: norm(r.province), total_damage: r2(dmg.byId[String(r.id)] || 0),
      water_level_cm: num(r.water_level_cm), status: norm(r.status),
    }))
    .sort((a, b) => b.total_damage - a.total_damage)
    .slice(0, 5);
  return {
    totalReports: reports.length, totalPlaces: current.length, damagePlaces: latest.length, currentDays: CURRENT_DAYS, pending: counts.pending, approved: counts.approved, rejected: counts.rejected,
    totalDamage: r2(dmg.total), totalStudents, severeCount: severe, riskCount: risk, teaching: teach, byPlaceType: byPlace,
    top5Schools: top5,
  };
}

function schoolIndex(schools: any[]) {
  const byId: Record<string, any> = {}, byCode: Record<string, any> = {};
  for (const sc of schools) {
    byId[String(sc.id)] = sc;
    const c = normSchoolCode(sc.school_code);
    if (c) byCode[c] = sc;
  }
  return (r: any) => byId[String(r.school_id)] || byCode[normSchoolCode(r.school_code)] || {};
}

export async function getMapData(ctx: Ctx, token: unknown, province: unknown, affiliation: unknown) {
  const s = await requireAuth(ctx, token);
  const [all, schools] = await Promise.all([loadReports(ctx.db), schoolsFor(ctx.db, s, ctx.waitUntil)]);
  return mapPoints(currentReports(dashboardReports(s, all, province, affiliation)), schools);
}

/** สรุปสถานการณ์สำหรับหน้าแรก (ไม่ต้องเข้าสู่ระบบ) ไม่มีข้อมูลบุคคล
    ยอดสรุปและแผนที่นับเฉพาะรายงานที่รับเรื่องแล้ว · latest = ฉบับล่าสุดของทุกหน่วยงาน พร้อมสถานะ */
const PUBLIC_VIEWER = { userId: 'public', username: 'public', fullname: '', role: 'reporter', province: '', district: '', school_id: '', affiliation_id: '', pid: '', tokenHash: '' } as S;
export async function publicFloodSummary(db: D1Database, province: string) {
  const [all, schools, damages] = await Promise.all([loadReports(db), schoolsFor(db), loadDamages(db)]);
  const reports = dashboardReports(PUBLIC_VIEWER, all, province, '');
  const { top5Schools, pending, rejected, ...stats } = computeStats(reports, damages);
  const registry: Record<string, number> = Object.fromEntries(PLACE_TYPES.map((t) => [t, 0]));
  const p = norm(province);
  for (const x of schools) if (x.active && (!p || norm(x.province) === p)) registry[placeTypeOf(x)] = (registry[placeTypeOf(x)] || 0) + 1;
  const points = mapPoints(currentReports(reports), schools, true) // หน่วยงานที่ไม่มีพิกัดยังอยู่ในรายการ
    .sort((a, b) => b.report_date.localeCompare(a.report_date) || b.water_level_cm - a.water_level_cm)
    .map(({ id, school_code, status, ...m }) => m);
  // จำนวนรายงานตามสถานะ
  const inProv = all.filter((r) => !p || norm(r.province) === p);
  const byStatus = { approved: inProv.filter((r) => norm(r.status) === 'approved').length, pending: inProv.filter((r) => norm(r.status) === 'pending').length };
  const at = (r: any) => ymd(r.report_date) + '|' + String(r.created_at || '');
  const latest = latestPerUnit(inProv, true)
    .sort((a, b) => at(b).localeCompare(at(a)))
    .slice(0, MAX_PUBLIC_LATEST)
    .map((r) => {
      const status = ['approved', 'rejected'].includes(norm(r.status)) ? norm(r.status) : 'pending';
      const unit = { place_type: placeTypeOf(r), school_name: norm(r.school_name), district: norm(r.district), report_date: ymd(r.report_date), status };
      // รายงานที่ยกเลิก: แสดงเฉพาะชื่อหน่วยงานและสถานะ ไม่เผยแพร่ตัวเลขที่ไม่ผ่านการตรวจ
      return status === 'rejected' ? unit : { ...unit, water_level_cm: num(r.water_level_cm), severity: severityOf(r.water_level_cm), teaching_status: norm(r.teaching_status) };
    });
  return { province: p, stats, registry, points, byStatus, latest };
}

function mapPoints(reports: any[], schools: any[], keepNoCoords = false) {
  const schoolOf = schoolIndex(schools);
  return reports
    .map((r) => {
      const sc = schoolOf(r);
      const useReport = num(r.lat) && num(r.lng);
      return {
        id: r.id, place_type: placeTypeOf(r), school_code: normSchoolCode(r.school_code || sc.school_code),
        school_name: norm(r.school_name), province: norm(r.province), district: norm(r.district),
        lat: useReport ? num(r.lat) : num(sc.lat), lng: useReport ? num(r.lng) : num(sc.lng),
        water_level_cm: num(r.water_level_cm), status: norm(r.status), severity: severityOf(r.water_level_cm),
        report_date: ymd(r.report_date), affected_students: int(r.affected_students), teaching_status: norm(r.teaching_status),
      };
    })
    .filter((m) => keepNoCoords || (m.lat !== 0 && m.lng !== 0));
}

export async function getChartData(ctx: Ctx, token: unknown, province: unknown, affiliation: unknown) {
  const s = await requireAuth(ctx, token);
  const [all, damages] = await Promise.all([loadReports(ctx.db), loadDamages(ctx.db)]);
  const reports = dashboardReports(s, all, province, affiliation);
  const byProvince: Record<string, number> = {}, byMonth: Record<string, number> = {}, byMonthSevere: Record<string, number> = {};
  const byDistrict: Record<string, number> = {}, byAffiliation: Record<string, number> = {};
  const byStatus: Record<string, number> = { pending: 0, approved: 0, rejected: 0 };
  const inc = (o: Record<string, number>, k: string) => (o[k] = (o[k] || 0) + 1);
  for (const r of reports) {
    inc(byProvince, norm(r.province) || 'ไม่ระบุ');
    inc(byDistrict, norm(r.district) || 'ไม่ระบุ');
    inc(byAffiliation, norm(r.affiliation) || 'ไม่ระบุ');
    const st = norm(r.status);
    if (byStatus[st] !== undefined) byStatus[st]++;
    const mk = ymd(r.report_date || r.created_at).slice(0, 7);
    if (mk) {
      inc(byMonth, mk);
      if (severityOf(r.water_level_cm) === 'severe') inc(byMonthSevere, mk);
    }
  }
  const byType = damageByReport(latestPerUnit(reports), damages).byType;
  for (const k of Object.keys(byType)) byType[k] = r2(byType[k]);
  return { byProvince, byMonth, byMonthSevere, byDamageType: byType, byStatus, byDistrict, byAffiliation };
}

export async function getAffiliationSummary(ctx: Ctx, token: unknown, province: unknown) {
  const s = await requireAuth(ctx, token);
  const [all, damages] = await Promise.all([loadReports(ctx.db), loadDamages(ctx.db)]);
  const reports = dashboardReports(s, all, province, '');
  const latest = latestPerUnit(reports), dmg = damageByReport(latest, damages);
  const map: Record<string, any> = {};
  const slot = (r: any) => (map[affOf(r)] ||= { affiliation: affOf(r), reports: 0, places: 0, severe: 0, risk: 0, pending: 0, approved: 0, students: 0, damage: 0 });
  for (const r of reports) {
    const o = slot(r);
    o.reports++;
    const st = norm(r.status);
    if (st === 'pending') o.pending++;
    else if (st === 'approved') o.approved++;
  }
  for (const r of currentReports(reports)) {
    const o = slot(r);
    o.places++;
    const sev = severityOf(r.water_level_cm);
    if (sev === 'severe') o.severe++;
    else if (sev === 'risk') o.risk++;
    if (hasTeaching(r)) o.students += int(r.affected_students);
  }
  for (const r of latest) slot(r).damage += dmg.byId[String(r.id)] || 0;
  return Object.values(map)
    .map((o: any) => ({ ...o, damage: r2(o.damage) }))
    .sort((a, b) => b.reports - a.reports || b.damage - a.damage);
}

/* ---------------- กระดานสถานะ ---------------- */

export async function getSchoolStatusBoard(ctx: Ctx, token: unknown, date: unknown, province: unknown, placeType: unknown) {
  const s = await requireAuth(ctx, token);
  const pt = PLACE_TYPES.includes(norm(placeType)) ? norm(placeType) : DEFAULT_PLACE_TYPE;
  const teachingType = TEACHING_PLACE_TYPES.includes(pt);
  const d = ymd(String(date || '').substring(0, 10)) || todayTH();
  const p = norm(province);
  const [all, schoolsAll, damages] = await Promise.all([loadReports(ctx.db), schoolsFor(ctx.db, s, ctx.waitUntil), loadDamages(ctx.db)]);

  let reports =
    s.role === 'admin' && s.userId !== 'public'
      ? all
      : s.userId === 'public' && PUBLIC_DASHBOARD
        ? all.filter((r) => isPublicVisible(r) || isOwner(s, r))
        : scopeReports(s, all);
  reports = reports.filter((r) => {
    const rd = ymd(r.report_date);
    return rd && rd <= d && norm(r.status) !== 'rejected' && (!p || norm(r.province) === p) && placeTypeOf(r) === pt;
  });

  const schools = schoolsAll.filter((x) => x.active && (!p || norm(x.province) === p) && placeTypeOf(x) === pt);
  const byId: Record<string, any> = {}, byCode: Record<string, any> = {}, byName: Record<string, any> = {};
  for (const sc of schools) {
    byId[String(sc.id)] = sc;
    const c = normSchoolCode(sc.school_code);
    if (c) byCode[c] = sc;
    byName[norm(sc.name).toLowerCase()] = sc;
  }

  const latest: Record<string, { r: any; sc: any }> = {};
  const newer = (a: any, b: any) => {
    const da = ymd(a.report_date), db = ymd(b.report_date);
    if (da !== db) return da > db;
    return String(a.created_at || '') > String(b.created_at || '');
  };
  for (const r of reports) {
    const sc = byId[String(r.school_id)] || byCode[normSchoolCode(r.school_code)] || byName[norm(r.school_name).toLowerCase()];
    if (!norm(r.school_name) && !sc) continue;
    const key = sc ? 'sc:' + sc.id : 'nm:' + norm(r.school_name).toLowerCase();
    if (!latest[key] || newer(r, latest[key].r)) latest[key] = { r, sc };
  }

  const item = (sc: any, r: any) => ({
    school_id: sc ? String(sc.id) : '',
    place_type: placeTypeOf(sc || r),
    school_code: normSchoolCode(sc ? sc.school_code : r && r.school_code),
    name: sc ? norm(sc.name) : norm(r.school_name),
    province: sc ? norm(sc.province) : norm(r.province),
    district: sc ? norm(sc.district) : norm(r.district),
    status: !r ? '' : teachingType
      ? (SCHOOL_STATUS_VALUES.includes(norm(r.teaching_status)) ? norm(r.teaching_status) : '')
      : (WORSHIP_STATUS_VALUES.includes(norm(r.teaching_status)) ? norm(r.teaching_status) : ''),
    flood_level: r ? floodStatusOf(r.water_level_cm) : '',
    affected: r ? int(r.affected_students) : 0,
    village: r ? norm(r.village) : '',
    moo: r ? norm(r.moo) : '',
    subdistrict: r ? norm(r.subdistrict) : '',
    has_report: !!r,
    report_id: r ? String(r.id) : '',
    report_date: r ? ymd(r.report_date) : '',
    report_status: r ? norm(r.status) : '',
    water_level_cm: r ? parseFloat(r.water_level_cm) || 0 : 0,
    mine: !!(s.school_id && sc && String(sc.id) === String(s.school_id)),
  });

  const items = schools.map((sc) => {
    const L = latest['sc:' + sc.id];
    return item(sc, L ? L.r : null);
  });
  for (const k of Object.keys(latest)) if (k.startsWith('nm:')) items.push(item(null, latest[k].r));
  items.sort((a, b) => (a.mine !== b.mine ? (a.mine ? -1 : 1) : (a.district + a.name).localeCompare(b.district + b.name, 'th')));

  const latestIds = new Set(Object.values(latest).map((x) => String(x.r.id)));
  const dmgById: Record<string, number> = {};
  for (const dm of damages) {
    const rid = String(dm.report_id);
    if (latestIds.has(rid)) dmgById[rid] = (dmgById[rid] || 0) + (parseFloat(dm.total_price) || 0);
  }
  const tot = { reports: reports.length, places: 0, affected: 0, staff: 0, rooms: 0, area_rai: 0, damage: 0, max_water_cm: 0, severe: 0, pending: 0 };
  for (const { r } of Object.values(latest)) {
    tot.places++;
    tot.affected += int(r.affected_students);
    tot.staff += int(r.affected_staff);
    tot.rooms += int(r.affected_rooms);
    tot.area_rai += parseFloat(r.flood_area_rai) || 0;
    tot.damage += dmgById[String(r.id)] || 0;
    const w = parseFloat(r.water_level_cm) || 0;
    if (w > tot.max_water_cm) tot.max_water_cm = w;
    if (w >= SEVERE_CM) tot.severe++;
    if (norm(r.status) === 'pending') tot.pending++;
  }
  tot.area_rai = r2(tot.area_rai);
  tot.damage = r2(tot.damage);
  const sum: any = { place_type: pt, schools: items.length, reported: 0, open: 0, closed: 0, online: 0, none: 0, totals: tot };
  for (const x of items) {
    if (x.status === 'เรียนปกติ') sum.open++;
    else if (x.status === 'หยุดทำการสอน') sum.closed++;
    else if (x.status === 'เรียนออนไลน์') sum.online++;
    else sum.none++;
    if (x.has_report) sum.reported++;
  }
  // จำนวนหน่วยงานในทะเบียนแยกประเภท (สำหรับปุ่มเลือกประเภท) — ประเภทที่เลือกใช้ยอดเดียวกับ "ทั้งหมด"
  const typeCounts: Record<string, number> = Object.fromEntries(PLACE_TYPES.map((t) => [t, 0]));
  for (const x of schoolsAll) if (x.active && (!p || norm(x.province) === p)) typeCounts[placeTypeOf(x)] = (typeCounts[placeTypeOf(x)] || 0) + 1;
  typeCounts[pt] = items.length;
  return { date: d, place_type: pt, items, summary: sum, typeCounts };
}

/* ---------------- การแจ้งเตือน ---------------- */

function canSeeNotif(s: S, n: any) {
  if (s.userId === 'public') return false;
  const tu = norm(n.target_user);
  if (tu) return tu === String(s.userId);
  const role = norm(n.target_role);
  if (s.role === 'admin') return role === 'admin' || role === '';
  if (role !== s.role) return false;
  const tp = norm(n.target_province);
  return !tp || tp === norm(s.province);
}
const readList = (v: unknown) => (norm(v) ? norm(v).split(',') : []);

async function visibleNotifs(ctx: Ctx, s: S, limit: number) {
  const { results } = await ctx.db
    .prepare(
      `SELECT * FROM notifications
       WHERE target_user = ?1 OR ((target_user IS NULL OR target_user = '') AND (target_role = ?2 OR (?2 = 'admin' AND (target_role IS NULL OR target_role = ''))))
       ORDER BY created_at DESC LIMIT ?3`
    )
    .bind(s.userId, s.role, limit)
    .all<any>();
  return results.filter((n) => canSeeNotif(s, n));
}

export async function getNotifications(ctx: Ctx, token: unknown) {
  const s = await requireAuth(ctx, token);
  if (s.userId === 'public') return [];
  return (await visibleNotifs(ctx, s, 200)).slice(0, 50).map((n) => ({
    id: n.id, type: n.type, message: n.message, related_id: n.related_id, created_at: n.created_at,
    is_read: readList(n.read_by).includes(String(s.userId)),
  }));
}

async function markRead(ctx: Ctx, s: S, onlyId: string | null) {
  if (s.userId === 'public') return { success: true };
  const uid = String(s.userId);
  const list = onlyId
    ? [await ctx.db.prepare('SELECT * FROM notifications WHERE id = ?').bind(onlyId).first<any>()].filter((n) => n && canSeeNotif(s, n))
    : await visibleNotifs(ctx, s, 1000);
  const stmts = list
    .filter((n) => !readList(n.read_by).includes(uid))
    .map((n) => ctx.db.prepare('UPDATE notifications SET read_by = ? WHERE id = ?').bind([...readList(n.read_by), uid].join(','), n.id));
  if (stmts.length) await ctx.db.batch(stmts);
  return { success: onlyId ? list.length > 0 : true };
}

export async function markNotificationRead(ctx: Ctx, token: unknown, notifId: unknown) {
  return markRead(ctx, await requireAuth(ctx, token), norm(notifId));
}
export async function markAllNotificationsRead(ctx: Ctx, token: unknown) {
  return markRead(ctx, await requireAuth(ctx, token), null);
}

/* ---------------- ส่งออก ---------------- */

const EXPORT_ROLES = ['admin', 'affiliation', 'province', 'district', 'school', 'reporter'];
const MAX_EXPORT_ROWS = 20000;
const STATUS_TH: Record<string, string> = { approved: 'รับเรื่องแล้ว', rejected: 'ไม่รับรายงาน', pending: 'รอดำเนินการ' };
const EXPORT_HEADERS = [
  'ลำดับ', 'ประเภท', 'รหัสหน่วยงาน', 'ชื่อหน่วยงาน', 'จังหวัด', 'อำเภอ', 'ตำบล', 'หมู่ที่', 'หมู่บ้าน', 'วันที่รายงาน',
  'วันเริ่มน้ำท่วม', 'วันสิ้นสุด', 'ระยะเวลาน้ำท่วม (วัน)', 'สถานการณ์น้ำ', 'สถานะการเรียนการสอน / ศาสนกิจ',
  'ระดับน้ำ (ซม.)', 'พื้นที่น้ำท่วม (ไร่)', 'ห้องเรียนได้รับผลกระทบ', 'ผู้ได้รับผลกระทบ (นักเรียน/เด็ก/พระภิกษุ)', 'บุคลากรได้รับผลกระทบ',
  'สาเหตุ', 'มูลค่าความเสียหาย (บาท)', 'สถานะ', 'ผู้รายงาน', 'ละติจูด', 'ลองจิจูด',
];

const safeText = (v: unknown) => {
  const t = norm(v);
  return /^[=+\-@\t\r]/.test(t) ? "'" + t : t;
};
const money = (v: unknown) => r2(num(v));

function floodDuration(start: unknown, end: unknown) {
  const s = ymd(start), e = ymd(end);
  if (!s) return { days: '' as number | '', ongoing: false, status: 'ไม่ระบุวันเริ่ม', text: '-' };
  const last = e || todayTH();
  if (last < s) return { days: '' as number | '', ongoing: false, status: 'วันที่ไม่ถูกต้อง', text: '-' };
  const days = Math.round((Date.parse(last + 'T00:00:00Z') - Date.parse(s + 'T00:00:00Z')) / 864e5) + 1;
  const ongoing = !e;
  return { days, ongoing, status: ongoing ? 'ยังท่วมอยู่' : 'สิ้นสุดแล้ว', text: days + ' วัน' + (ongoing ? ' (ยังท่วมอยู่)' : '') };
}

function fmtDate(v: unknown) {
  if (v === '' || v == null) return '';
  const str0 = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(str0) ? new Date(str0 + 'T00:00:00Z') : thDate(new Date(str0));
  if (isNaN(d.getTime())) return safeText(v);
  const dd = String(d.getUTCDate()).padStart(2, '0'), mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getUTCFullYear() + 543}`;
}

async function exportReports(ctx: Ctx, token: unknown, filters: any) {
  const s = await requireRole(ctx, token, EXPORT_ROLES);
  if (s.userId === 'public') throw fail('ACCESS_DENIED');
  const [all, schools, damages] = await Promise.all([loadReports(ctx.db), loadSchools(ctx.db), loadDamages(ctx.db)]);
  const reports = filterReports(s, all, filters).filter((r) => canSeeReport(s, r));
  if (reports.length > MAX_EXPORT_ROWS) throw new Error('ข้อมูลมากเกินไป กรุณากรองให้แคบลง');
  const ids = new Set(reports.map((r) => String(r.id)));
  const totals: Record<string, number> = {};
  for (const d of damages) {
    const k = String(d.report_id);
    if (ids.has(k)) totals[k] = (totals[k] || 0) + num(d.total_price);
  }
  console.log('EXPORT', s.username, s.role, reports.length);
  return { session: s, reports, totals, schoolOf: schoolIndex(schools) };
}

function reportPlace(r: any, sc: any) {
  const useReport = num(r.lat) && num(r.lng);
  return {
    code: normSchoolCode(r.school_code) || normSchoolCode(sc.school_code),
    lat: useReport ? num(r.lat) : num(sc.lat) || '',
    lng: useReport ? num(r.lng) : num(sc.lng) || '',
  };
}

function exportRows(x: { reports: any[]; totals: Record<string, number>; schoolOf: (r: any) => any }) {
  const rows: (string | number)[][] = [];
  x.reports.forEach((r, i) => {
    const st = norm(r.status);
    const fd = floodDuration(r.flood_start, r.flood_end);
    const pl = reportPlace(r, x.schoolOf(r));
    rows.push([
      i + 1, placeTypeOf(r), pl.code, safeText(r.school_name), safeText(r.province), safeText(r.district),
      safeText(r.subdistrict), safeText(r.moo), safeText(r.village), fmtDate(r.report_date), fmtDate(r.flood_start),
      fmtDate(r.flood_end), fd.days, fd.status, statusOf(r) || '-', num(r.water_level_cm), num(r.flood_area_rai),
      int(r.affected_rooms), int(r.affected_students), int(r.affected_staff), safeText(r.flood_cause),
      money(x.totals[String(r.id)]), STATUS_TH[st] || 'รอดำเนินการ', safeText(r.reporter_name), pl.lat, pl.lng,
    ]);
  });
  return rows;
}

/** ข้อมูลทั้งหมดสำหรับซิงก์ลง Google Sheets (เรียกจาก /api/sync ด้วยกุญแจลับ ไม่ผ่าน session) */
export async function syncExport(db: D1Database) {
  const [all, schools, damages] = await Promise.all([loadReports(db), loadSchools(db), loadDamages(db)]);
  const reports = all.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const totals: Record<string, number> = {};
  for (const d of damages) totals[String(d.report_id)] = (totals[String(d.report_id)] || 0) + num(d.total_price);
  const rows = exportRows({ reports, totals, schoolOf: schoolIndex(schools) });
  // คอลัมน์ท้าย: รหัสรายงาน (ใช้อ้างอิงกลับ) และเวลาสร้าง
  return {
    headers: [...EXPORT_HEADERS, 'รหัสรายงาน', 'บันทึกเมื่อ'],
    rows: rows.map((row, i) => [...row, reports[i].id, reports[i].created_at]),
    generated_at: new Date().toISOString(),
  };
}

export async function exportCSV(ctx: Ctx, token: unknown, filters: any) {
  const x = await exportReports(ctx, token, filters);
  const rows: (string | number)[][] = [EXPORT_HEADERS, ...exportRows(x)];
  const csv = rows.map((row) => row.map((c) => (typeof c === 'number' ? String(c) : '"' + String(c).replace(/"/g, '""') + '"')).join(',')).join('\r\n');
  return '﻿' + csv + '\r\n';
}

export async function exportCopyToSheet(ctx: Ctx, token: unknown) {
  await requireRole(ctx, token, ['admin']);
  return {
    success: false,
    message: 'ระบบใหม่ไม่ได้เก็บข้อมูลใน Google Sheet แล้ว กรุณาใช้ "ส่งออก CSV" แล้วเปิดด้วย Google Sheets หรือ Excel',
  };
}

export async function exportPrintData(ctx: Ctx, token: unknown, filters: any) {
  const x = await exportReports(ctx, token, filters);
  let grand = 0;
  const list = x.reports.map((r, i) => {
    const total = money(x.totals[String(r.id)]);
    grand += total;
    const st = norm(r.status);
    const fd = floodDuration(r.flood_start, r.flood_end);
    const pl = reportPlace(r, x.schoolOf(r));
    return {
      no: i + 1, place_type: placeTypeOf(r), school_code: pl.code, school_name: norm(r.school_name), province: norm(r.province),
      district: norm(r.district), report_date: fmtDate(r.report_date), flood_start: fmtDate(r.flood_start), flood_end: fmtDate(r.flood_end),
      flood_days: fd.days, flood_ongoing: fd.ongoing, flood_duration_text: fd.text, teaching_status: statusOf(r), lat: pl.lat, lng: pl.lng,
      water_level_cm: num(r.water_level_cm), affected_students: int(r.affected_students), flood_cause: norm(r.flood_cause),
      damage_total: total, status: st, status_th: STATUS_TH[st] || 'รอดำเนินการ',
    };
  });
  const now = thDate(new Date());
  const p2 = (n: number) => String(n).padStart(2, '0');
  return {
    reports: list,
    grandTotal: r2(grand),
    exportDate: `${p2(now.getUTCDate())}/${p2(now.getUTCMonth() + 1)}/${now.getUTCFullYear() + 543} ${p2(now.getUTCHours())}:${p2(now.getUTCMinutes())}`,
    exportBy: norm(x.session.fullname),
  };
}
