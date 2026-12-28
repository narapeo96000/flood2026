import type { Env } from '../types';
import { newId, nowIso } from './util';
import { canSeeReport, getReportRaw, norm, type S } from '../rpc/core';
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
  sos: boolean;
  /** รายงานน้ำท่วม: ไม่ระบุ = ค่าเริ่มต้นตามบทบาท (สถานศึกษาขึ้นไปรับรายงานใหม่) */
  reports?: boolean;
  districts: string[];
}

export function parsePrefs(raw: string | null): Prefs {
  try {
    const p = JSON.parse(raw || '{}');
    return {
      alerts: p.alerts !== false,
      sos: p.sos === true,
      reports: typeof p.reports === 'boolean' ? p.reports : undefined,
      districts: Array.isArray(p.districts) ? p.districts.map(String).slice(0, 20) : [],
    };
  } catch {
    return { alerts: true, sos: false, districts: [] };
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

/** ประมวลผลคิว ใช้ subrequest ไม่เกิน budget คืนจำนวนที่ส่ง */
export async function processPushJobs(env: Env, budget = Number(env.PUSH_BATCH || 40)): Promise<number> {
  const keys = vapid(env);
  if (!keys) return 0;
  let used = 0;
  const jobs = await env.DB.prepare("SELECT * FROM push_jobs WHERE status = 'pending' ORDER BY created_at LIMIT 5").all<any>();
  for (const job of jobs.results) {
    if (used >= budget) break;
    const payload = JSON.parse(job.payload) as PushPayload;
    const jobDistricts: string[] = JSON.parse(job.districts || '[]');
    let cursor: string = job.cursor;
    let sent = 0, failed = 0, removed = 0;
    let finished = false;
    // รายงาน: stage 'new' → บุคลากรระดับสถานศึกษาขึ้นไปตามพื้นที่รับผิดชอบ · stage 'approved' → ทุกคนที่เลือกเปิดเอง
    const meta = payload as PushPayload & { reportId?: string; stage?: string };
    const report = job.kind === 'report' ? await getReportRaw(env.DB, meta.reportId) : null;
    if (job.kind === 'report' && !report) finished = true;

    while (!finished && used < budget) {
      const sql =
        job.kind === 'sos'
          ? `SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id
             WHERE s.id > ? AND u.status = 'active' AND u.role IN ('admin','affiliation','province','district')
             ORDER BY s.id LIMIT 100`
          : job.kind === 'report'
            ? `SELECT s.*, u.role, u.status AS user_status, u.province, u.district, u.school_id, u.affiliation_id
               FROM push_subscriptions s LEFT JOIN users u ON u.id = s.user_id WHERE s.id > ? ORDER BY s.id LIMIT 100`
            : 'SELECT * FROM push_subscriptions WHERE id > ? ORDER BY id LIMIT 100';
      const { results } = await env.DB.prepare(sql).bind(cursor).all<any>();
      if (!results.length) {
        finished = true;
        break;
      }
      for (const sub of results) {
        if (used >= budget) break;
        cursor = sub.id;
        const prefs = parsePrefs(sub.prefs);
        if (job.kind === 'sos' && !prefs.sos) continue;
        if (job.kind === 'alert') {
          if (!prefs.alerts) continue;
          // ผู้ใช้เลือกอำเภอไว้ และประกาศนี้ระบุอำเภอ → ต้องมีอำเภอตรงกันอย่างน้อย 1 แห่ง
          if (prefs.districts.length && jobDistricts.length && !jobDistricts.some((d) => prefs.districts.includes(d))) continue;
        }
        if (job.kind === 'report') {
          if (meta.stage === 'new') {
            const staff = sub.user_status === 'active' && ['admin', 'affiliation', 'province', 'district', 'school'].includes(sub.role);
            const viewer = { userId: sub.user_id, role: sub.role, province: norm(sub.province), district: norm(sub.district), school_id: norm(sub.school_id), affiliation_id: norm(sub.affiliation_id) } as S;
            if (!staff || prefs.reports === false || !canSeeReport(viewer, report)) continue;
          } else {
            if (prefs.reports !== true) continue;
            if (prefs.districts.length && jobDistricts.length && !jobDistricts.some((d) => prefs.districts.includes(d))) continue;
          }
        }
        used++;
        const r = await sendPush(sub, payload, keys, {
          urgency: payload.level === 'severe' || job.kind === 'sos' ? 'high' : 'normal',
          topic: payload.tag,
        });
        if (r.ok) {
          sent++;
          if (sub.fail_count) await env.DB.prepare('UPDATE push_subscriptions SET fail_count = 0 WHERE id = ?').bind(sub.id).run();
        } else if (r.gone || sub.fail_count >= 9) {
          removed++;
          await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(sub.id).run();
        } else {
          failed++;
          await env.DB.prepare('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?').bind(sub.id).run();
        }
      }
      if (results.length < 100 && cursor === results[results.length - 1].id) {
        finished = true;
        break;
      }
    }

    await env.DB.prepare(
      `UPDATE push_jobs SET cursor = ?, sent = sent + ?, failed = failed + ?, removed = removed + ?,
         status = ?, finished_at = ? WHERE id = ?`
    )
      .bind(cursor, sent, failed, removed, finished ? 'done' : 'pending', finished ? nowIso() : null, job.id)
      .run();
  }
  return used;
}
