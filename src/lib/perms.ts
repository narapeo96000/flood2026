/* สิทธิ์การใช้งานแยกตามบทบาท (ผู้ดูแลระบบกำหนดเองที่เมนู "ตั้งค่า")
   - ระดับ: 0 = ปิดการมองเห็น · 1 = มองเห็นแต่ไม่อนุญาต · 2 = มองเห็นและอนุญาต
   - เก็บใน settings.permissions เฉพาะค่าที่ต่างจากค่าเริ่มต้น · admin มีสิทธิ์ครบเสมอ (กันล็อกตัวเองออกจากระบบ)
   - สิทธิ์นี้ไม่ขยายพื้นที่รับผิดชอบ: เห็น/รับเรื่อง/ลบได้เฉพาะรายงานในขอบเขตของบทบาทเหมือนเดิม */
export type Level = 0 | 1 | 2;
export const PERM_ROLES = ['affiliation', 'province', 'district', 'school', 'reporter', 'public'] as const;
export type PermRole = (typeof PERM_ROLES)[number];
export const PERM_KEY = 'permissions';

const LOGGED_IN: PermRole[] = ['affiliation', 'province', 'district', 'school', 'reporter'];
const STAFF: PermRole[] = ['affiliation', 'province', 'district'];
const EVERYONE: PermRole[] = [...LOGGED_IN, 'public'];

interface Feature {
  key: string;
  group: string;
  label: string;
  hint: string;
  /** บทบาทที่กำหนดสิทธิ์นี้ได้ (นอกนั้นใช้ไม่ได้เสมอ) */
  roles: PermRole[];
  /** บทบาทที่อนุญาตโดยค่าเริ่มต้น */
  on: PermRole[];
  /** ต้องอนุญาตรายการนี้ก่อน */
  needs?: string;
}

export const FEATURES: Feature[] = [
  { key: 'dashboard', group: 'ดูข้อมูล', label: 'แดชบอร์ด', hint: 'ยอดสรุป กราฟ และแผนที่', roles: EVERYONE, on: EVERYONE },
  { key: 'reports', group: 'ดูข้อมูล', label: 'รายการรายงานน้ำท่วม', hint: 'ค้นหาและเปิดดูรายละเอียดรายงาน', roles: EVERYONE, on: EVERYONE },
  { key: 'status', group: 'ดูข้อมูล', label: 'สถานะหน่วยงาน', hint: 'กระดานสถานะการเรียนการสอนและศาสนกิจ', roles: EVERYONE, on: EVERYONE },
  { key: 'export', group: 'ดูข้อมูล', label: 'ส่งออกรายงาน', hint: 'ไฟล์ CSV และพิมพ์', roles: LOGGED_IN, on: LOGGED_IN },
  { key: 'report_create', group: 'จัดการรายงาน', label: 'สร้างรายงาน', hint: 'รวมแนบรูปและความเสียหายของรายงานที่เพิ่งสร้าง (ภายใน 1 ชั่วโมง)', roles: LOGGED_IN, on: LOGGED_IN },
  { key: 'report_edit', group: 'จัดการรายงาน', label: 'แก้ไขรายงาน', hint: 'รายงานของตนหรือหน่วยงานตน ที่ยังไม่รับเรื่อง', roles: LOGGED_IN, on: LOGGED_IN, needs: 'reports' },
  { key: 'report_approve', group: 'จัดการรายงาน', label: 'รับเรื่อง / ไม่รับรายงาน', hint: 'เฉพาะในพื้นที่รับผิดชอบ และไม่ใช่รายงานของตนเอง', roles: STAFF, on: ['province', 'district'], needs: 'reports' },
  { key: 'report_delete', group: 'จัดการรายงาน', label: 'ลบรายงาน', hint: 'ลบถาวร เฉพาะในขอบเขตของตนที่ยังไม่รับเรื่อง', roles: LOGGED_IN, on: [], needs: 'reports' },
  { key: 'unit_save', group: 'ทะเบียนหน่วยงาน', label: 'เพิ่ม/แก้ไขหน่วยงานจากฟอร์มรายงาน', hint: 'แก้ได้เฉพาะหน่วยงานของตนหรือที่ตนเพิ่ม', roles: LOGGED_IN, on: LOGGED_IN },
  { key: 'schools_view', group: 'ทะเบียนหน่วยงาน', label: 'เมนูทะเบียนหน่วยงาน', hint: 'ดูรายชื่อ รหัส และพิกัด', roles: LOGGED_IN, on: [] },
  { key: 'schools_edit', group: 'ทะเบียนหน่วยงาน', label: 'จัดการทะเบียนหน่วยงาน', hint: 'เพิ่ม/แก้ไขในพื้นที่รับผิดชอบ (การลบเฉพาะผู้ดูแลระบบ)', roles: STAFF, on: [], needs: 'schools_view' },
  { key: 'sos_view', group: 'งานฉุกเฉิน (หน้าเจ้าหน้าที่)', label: 'ดูคำขอ SOS', hint: 'มีชื่อ เบอร์โทร และพิกัดผู้ขอ รวมถึงรับแจ้งเตือน SOS', roles: STAFF, on: STAFF },
  { key: 'sos_handle', group: 'งานฉุกเฉิน (หน้าเจ้าหน้าที่)', label: 'รับเรื่อง / ปิดเรื่อง SOS', hint: 'เปลี่ยนสถานะคำขอ', roles: STAFF, on: STAFF, needs: 'sos_view' },
  { key: 'alert_send', group: 'งานฉุกเฉิน (หน้าเจ้าหน้าที่)', label: 'ออกประกาศเตือนภัย', hint: 'ระดับอำเภอออกได้เฉพาะอำเภอของตน', roles: STAFF, on: ['province'] },
  { key: 'shelter_edit', group: 'งานฉุกเฉิน (หน้าเจ้าหน้าที่)', label: 'จัดการศูนย์พักพิง', hint: 'เพิ่ม แก้ไข ลบ และนำเข้า ทั้งจังหวัด', roles: STAFF, on: [] },
  { key: 'hotline_edit', group: 'งานฉุกเฉิน (หน้าเจ้าหน้าที่)', label: 'จัดการสายด่วน', hint: 'เพิ่ม แก้ไข และลบ ทั้งจังหวัด', roles: STAFF, on: [] },
];
const BY_KEY = Object.fromEntries(FEATURES.map((f) => [f.key, f]));

/** ฟังก์ชัน RPC → สิทธิ์ที่ต้องมี (การแก้ไขรายงานตรวจใน assertReportAccess) */
export const FN_PERM: Record<string, string> = {
  getStats: 'dashboard', getMapData: 'dashboard', getChartData: 'dashboard', getAffiliationSummary: 'dashboard',
  getReports: 'reports', getReport: 'reports', getDamages: 'reports', getDamagesSummary: 'reports',
  getSchoolStatusBoard: 'status', exportCSV: 'export', exportPrintData: 'export',
  createReport: 'report_create', approveReport: 'report_approve', deleteReport: 'report_delete', deleteReports: 'report_delete',
  saveUnit: 'unit_save', addSchool: 'schools_edit', updateSchool: 'schools_edit',
};

export type Overrides = Partial<Record<PermRole, Record<string, Level>>>;
export type Perms = Record<string, Level>;

export function parseOverrides(raw: unknown): Overrides {
  try {
    const v = JSON.parse(String(raw || '{}'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
export const loadOverrides = async (db: D1Database) =>
  parseOverrides((await db.prepare('SELECT value FROM settings WHERE key = ?').bind(PERM_KEY).first<{ value: string }>())?.value);

export const applies = (role: string, key: string) => !!BY_KEY[key]?.roles.includes(role as PermRole);
const defaultLevel = (role: PermRole, f: Feature): Level => (f.on.includes(role) ? 2 : 0);

/** สิทธิ์จริงของบทบาท (role = 'public' สำหรับผู้ไม่เข้าสู่ระบบ) */
export function permsOf(role: string, over: Overrides): Perms {
  const out: Perms = {};
  for (const f of FEATURES) {
    if (role === 'admin') { out[f.key] = 2; continue; }
    if (!applies(role, f.key)) { out[f.key] = 0; continue; }
    const v = over[role as PermRole]?.[f.key];
    out[f.key] = v === 0 || v === 1 || v === 2 ? v : defaultLevel(role as PermRole, f);
  }
  for (const f of FEATURES) if (f.needs && out[f.key] === 2 && out[f.needs] !== 2) out[f.key] = 1;
  return out;
}

/** รวมค่าที่ผู้ดูแลระบบส่งมา เก็บเฉพาะบทบาท/สิทธิ์ที่รู้จักและต่างจากค่าเริ่มต้น */
export function mergeOverrides(cur: Overrides, changes: any): Overrides {
  const out: Overrides = {};
  for (const role of PERM_ROLES) {
    const row: Record<string, Level> = {};
    for (const f of FEATURES) {
      if (!f.roles.includes(role)) continue;
      const sent = changes?.[role]?.[f.key];
      const v = sent === 0 || sent === 1 || sent === 2 ? sent : cur[role]?.[f.key];
      if ((v === 0 || v === 1 || v === 2) && v !== defaultLevel(role, f)) row[f.key] = v;
    }
    if (Object.keys(row).length) out[role] = row;
  }
  return out;
}

/** บทบาทที่ได้รับแจ้งเตือน SOS */
export const sosRoles = (over: Overrides) => ['admin', ...STAFF.filter((r) => permsOf(r, over).sos_view === 2)];
