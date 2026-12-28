import type { Env } from '../types';
import { newId, nowIso } from './util';
import { canSeeReport, getReportRaw, norm, type S } from '../rpc/core';
import { type Overrides, loadOverrides, permsOf, sosRoles } from './perms';
import { sendPush, type VapidKeys } from './webpush';

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  level?: string;
}

export interface Prefs {
  alerts: boolean;
  /** SOS: ไม่ระบุ = เจ้าหน้าที่ได้รับ (ส่งเฉพาะบัญชีเจ้าหน้าที่อยู่แล้ว) */
  sos?: boolean;
  /** รายงานน้ำท่วม: ไม่ระบุ = ค่าเริ่มต้นตามบทบาท (สถานศึกษาขึ้นไปรับรายงานใหม่) */
  reports?: boolean;
  districts: string[];
}

export function parsePrefs(raw: string | null): Prefs {
  try {
    const p = JSON.parse(raw || '{}');
    return {
      alerts: p.alerts !== false,
      sos: typeof p.sos === 'boolean' ? p.sos : undefined,
      reports: typeof p.reports === 'boolean' ? p.reports : undefined,
      districts: Array.isArray(p.districts) ? p.districts.map(String).slice(0, 20) : [],
    };
  } catch {
    return { alerts: true, districts: [] };
  }
}

function vapid(env: Env): VapidKeys | null {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK) return null;
  return { publicKey: env.VAPID_PUBLIC_KEY, privateJwk: env.VAPID_PRIVATE_JWK, subject: env.PUSH_SUBJECT };
}

export async function enqueuePush(env: Env, kind: 'alert' | 'sos' | 'report', payload: PushPayload, districts: string[] = []) {
  const id = newId('pj_');
  await env.DB.prepare('INSERT INTO push_jobs (id, kind, payload, districts) VALUES (?, ?, ?, ?)')
    .bind(id, kind, JSON.stringify(payload), JSON.stringify(districts))
    .run();
  return id;
}

const LEASE_MS = 90_000;
const SEND_PARALLEL = 6; // Workers เปิดการเชื่อมต่อขาออกพร้อมกันได้ 6 เส้น
/** รายชื่อบทบาทมาจากค่าคงที่ในโค้ด ไม่ใช่ข้อมูลผู้ใช้ */
const sosRolesSql = (over: Overrides) => `(${sosRoles(over).map((r) => `'${r}'`).join(',')})`;

/** จองงานถัดไปแบบ atomic (SOS ก่อน → ประกาศเตือน → รายงาน) งานที่ผู้อื่นจองอยู่จะถูกข้าม จึงไม่ส่งซ้ำ */
async function claimJob(db: D1Database): Promise<any | null> {
  const now = Date.now();
  return db
    .prepare(
      `UPDATE push_jobs SET lease_until = ?1 WHERE id = (
         SELECT id FROM push_jobs WHERE status = 'pending' AND lease_until < ?2
         ORDER BY CASE kind WHEN 'sos' THEN 0 WHEN 'alert' THEN 1 ELSE 2 END, created_at LIMIT 1
       ) AND lease_until < ?2 RETURNING *`
    )
    .bind(now + LEASE_MS, now)
    .first<any>();
}

/** จำนวนเครื่องของเจ้าหน้าที่ที่จะได้รับแจ้ง SOS */
export async function sosDeviceCount(db: D1Database): Promise<number> {
  const roles = sosRolesSql(await loadOverrides(db));
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM push_subscriptions s JOIN users u ON u.id = s.user_id
       WHERE u.status = 'active' AND u.role IN ${roles} AND COALESCE(json_extract(s.prefs, '$.sos'), 1) <> 0`
    )
    .first<{ n: number }>();
  return r?.n ?? 0;
}

function wants(kind: string, sub: any, prefs: Prefs, jobDistricts: string[], report: any, stage: string | undefined, over: Overrides): boolean {
  const areaOk = !prefs.districts.length || !jobDistricts.length || jobDistricts.some((d) => prefs.districts.includes(d));
  if (kind === 'sos') return prefs.sos !== false;
  if (kind === 'alert') return prefs.alerts && areaOk; // ผู้ใช้เลือกอำเภอไว้ และประกาศระบุอำเภอ → ต้องตรงกันอย่างน้อย 1 แห่ง
  if (stage !== 'new') return prefs.reports === true && areaOk;
  const staff = sub.user_status === 'active' && ['admin', 'affiliation', 'province', 'district', 'school'].includes(sub.role);
  const viewer = { userId: sub.user_id, role: sub.role, province: norm(sub.province), district: norm(sub.district), school_id: norm(sub.school_id), affiliation_id: norm(sub.affiliation_id) } as S;
  return staff && permsOf(sub.role, over).reports === 2 && prefs.reports !== false && norm(report.reporter_id) !== norm(sub.user_id) && canSeeReport(viewer, report);
}

/** ประมวลผลคิว ใช้ subrequest ไม่เกิน budget คืนจำนวนที่ส่ง */
export async function processPushJobs(env: Env, budget = Number(env.PUSH_BATCH || 40)): Promise<number> {
  const keys = vapid(env);
  if (!keys) return 0;
  let used = 0;
  while (used < budget) {
    const job = await claimJob(env.DB);
    if (!job) break;
    const over = await loadOverrides(env.DB);
    const payload = JSON.parse(job.payload) as PushPayload;
    const jobDistricts: string[] = JSON.parse(job.districts || '[]');
    let cursor: string = job.cursor;
    let sent = 0, failed = 0, removed = 0;
    // รายงาน: stage 'new' → บุคลากรระดับสถานศึกษาขึ้นไปตามพื้นที่รับผิดชอบ · stage 'approved' → ทุกคนที่เลือกเปิดเอง
    const meta = payload as PushPayload & { reportId?: string; stage?: string };
    const report = job.kind === 'report' ? await getReportRaw(env.DB, meta.reportId) : null;
    let finished = job.kind === 'report' && !report;

    while (!finished && used < budget) {
      const sql =
        job.kind === 'sos'
          ? `SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id
             WHERE s.id > ? AND u.status = 'active' AND u.role IN ${sosRolesSql(over)} ORDER BY s.id LIMIT 100`
          : job.kind === 'report'
            ? `SELECT s.*, u.role, u.status AS user_status, u.province, u.district, u.school_id, u.affiliation_id
               FROM push_subscriptions s LEFT JOIN users u ON u.id = s.user_id WHERE s.id > ? ORDER BY s.id LIMIT 100`
            : 'SELECT * FROM push_subscriptions WHERE id > ? ORDER BY id LIMIT 100';
      const { results } = await env.DB.prepare(sql).bind(cursor).all<any>();
      const batch: any[] = [];
      let seen = 0;
      for (const sub of results) {
        if (used + batch.length >= budget) break;
        seen++;
        cursor = sub.id;
        if (wants(job.kind, sub, parsePrefs(sub.prefs), jobDistricts, report, meta.stage, over)) batch.push(sub);
      }
      for (let i = 0; i < batch.length; i += SEND_PARALLEL) {
        await Promise.all(
          batch.slice(i, i + SEND_PARALLEL).map(async (sub) => {
            const r = await sendPush(sub, payload, keys, {
              urgency: payload.level === 'severe' || job.kind === 'sos' ? 'high' : 'normal',
              topic: payload.tag,
            });
            if (r.ok) {
              sent++;
              if (sub.fail_count) await env.DB.prepare('UPDATE push_subscriptions SET fail_count = 0 WHERE id = ?').bind(sub.id).run();
            } else if (r.gone || sub.fail_count >= 49) {   // บริการ push ล่มชั่วคราวต้องไม่ทำให้เครื่องเจ้าหน้าที่หลุดจากรายการ
              removed++;
              await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
            } else {
              failed++;
              await env.DB.prepare('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?').bind(sub.id).run();
            }
          })
        );
      }
      used += batch.length;
      if (results.length < 100 && seen === results.length) finished = true;
    }

    await env.DB.prepare(
      `UPDATE push_jobs SET cursor = ?, sent = sent + ?, failed = failed + ?, removed = removed + ?,
         status = ?, finished_at = ?, lease_until = 0 WHERE id = ?`
    )
      .bind(cursor, sent, failed, removed, finished ? 'done' : 'pending', finished ? nowIso() : null, job.id)
      .run();
  }
  return used;
}

/** SOS ที่ยังไม่มีผู้รับเรื่อง → แจ้งเจ้าหน้าที่ซ้ำเมื่อครบ 10, 30 และ 60 นาที */
const ESCALATE_MIN = [10, 30, 60];
export async function escalateSos(env: Env): Promise<number> {
  const { results } = await env.DB
    .prepare(
      `SELECT id, district, needs, people_count, created_at, escalations FROM sos_requests
       WHERE status = 'new' AND escalations < ? AND created_at > ? AND created_at < ? ORDER BY created_at LIMIT 20`
    )
    .bind(ESCALATE_MIN.length, new Date(Date.now() - 24 * 3600e3).toISOString(), new Date(Date.now() - ESCALATE_MIN[0] * 60e3).toISOString())
    .all<any>();
  let n = 0;
  for (const r of results) {
    const waited = Math.floor((Date.now() - Date.parse(r.created_at)) / 60e3);
    if (waited < ESCALATE_MIN[r.escalations]) continue;
    const upd = await env.DB.prepare("UPDATE sos_requests SET escalations = escalations + 1 WHERE id = ? AND escalations = ? AND status = 'new'").bind(r.id, r.escalations).run();
    if (!upd.meta.changes) continue;
    await enqueuePush(env, 'sos', {
      title: `🚨 SOS ยังไม่มีผู้รับเรื่อง ${waited} นาที${r.district ? ' อ.' + r.district : ''}`,
      body: [JSON.parse(r.needs || '[]').join(', '), r.people_count ? `${r.people_count} คน` : ''].filter(Boolean).join(' · ') || 'โปรดตรวจสอบและรับเรื่อง',
      url: '/admin.html#sos', tag: r.id + '-e' + (r.escalations + 1), level: 'severe',
    });
    n++;
  }
  return n;
}
