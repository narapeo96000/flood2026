/* แบบประเมินความพึงพอใจ: ส่งและดูสรุปภาพรวมได้โดยไม่ต้องเข้าระบบ · รายละเอียด (ข้อเสนอแนะ ผู้ตอบ) เฉพาะผู้ดูแล */
import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { requireRole, readSession } from '../lib/auth';
import { clientIp, rateLimit, sha256Hex, str } from '../lib/util';

export const QUESTIONS = [
  ['q1', 'ใช้งานง่าย ไม่ซับซ้อน'],
  ['q2', 'ข้อมูลถูกต้อง ครบถ้วน ทันสมัย'],
  ['q3', 'ความรวดเร็วและความเสถียรของระบบ'],
  ['q4', 'การออกแบบหน้าจอ อ่านง่าย สวยงาม'],
  ['q5', 'เป็นประโยชน์ต่อการเตรียมรับมือและรายงานสถานการณ์'],
] as const;
const GROUPS = ['ประชาชนทั่วไป', 'ครู/บุคลากรทางการศึกษา', 'เจ้าหน้าที่/ผู้รายงาน', 'ผู้บริหาร', 'อื่น ๆ'];
const score = (v: unknown) => { const n = Math.round(Number(v)); return n >= 1 && n <= 5 ? n : null; };

export const surveyPublic = new Hono<AppEnv>();

surveyPublic.get('/questions', (c) => c.json({ questions: QUESTIONS.map(([k, t]) => ({ key: k, text: t })), groups: GROUPS }));

surveyPublic.post('/', async (c) => {
  const b = await c.req.json<any>().catch(() => ({}));
  if (b.website) return c.json({ ok: true });   // honeypot
  const overall = score(b.overall);
  if (!overall) return c.json({ ok: false, message: 'กรุณาให้คะแนนความพึงพอใจโดยรวม' }, 400);
  const ipKey = (await sha256Hex(clientIp(c.req.raw))).slice(0, 16);
  if (!(await rateLimit(c.env.KV, 'survey:' + ipKey, 5, 3600))) return c.json({ ok: false, message: 'ส่งแบบประเมินบ่อยเกินไป กรุณาลองใหม่ภายหลัง' }, 429);
  const s = await readSession(c).catch(() => null);
  const grp = GROUPS.includes(b.grp) ? b.grp : null;
  const comment = str(b.comment, 1000) || null;
  const q = QUESTIONS.map(([k]) => score(b[k]));
  await c.env.DB
    .prepare(`INSERT INTO survey_responses (grp, q1, q2, q3, q4, q5, overall, comment, user_id, line_user_id, ua)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT line_user_id FROM users WHERE id = ?), ?)`)
    .bind(grp, ...q, overall, comment, s?.uid || null, s?.uid || null, (c.req.header('user-agent') || '').slice(0, 200))
    .run();
  return c.json({ ok: true });
});

/** สรุปภาพรวม (สาธารณะ): จำนวน ค่าเฉลี่ย การกระจายคะแนน กลุ่มผู้ตอบ — ไม่มีข้อความและตัวตนผู้ตอบ */
surveyPublic.get('/summary', async (c) => {
  const db = c.env.DB;
  const [agg, dist, grp, recent] = await Promise.all([
    db.prepare('SELECT COUNT(*) n, AVG(q1) q1, AVG(q2) q2, AVG(q3) q3, AVG(q4) q4, AVG(q5) q5, AVG(overall) overall, SUM(CASE WHEN comment IS NOT NULL THEN 1 ELSE 0 END) comments FROM survey_responses').first<any>(),
    db.prepare('SELECT overall, COUNT(*) n FROM survey_responses GROUP BY overall').all<any>(),
    db.prepare("SELECT COALESCE(grp, 'ไม่ระบุ') g, COUNT(*) n, AVG(overall) avg FROM survey_responses GROUP BY g ORDER BY n DESC").all<any>(),
    db.prepare("SELECT COUNT(*) n FROM survey_responses WHERE at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')").first<any>(),
  ]);
  const r1 = (v: unknown) => (v == null ? null : Math.round(Number(v) * 100) / 100);
  const n = Number(agg?.n || 0);
  const d: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  for (const x of dist.results) d[x.overall] = x.n;
  c.header('Cache-Control', 'public, max-age=60');
  return c.json({
    n, last30: Number(recent?.n || 0), overall: r1(agg?.overall), comments: Number(agg?.comments || 0),
    items: QUESTIONS.map(([k, t]) => ({ key: k, text: t, avg: r1(agg?.[k]) })),
    distribution: d,
    groups: grp.results.map((x) => ({ group: x.g, n: x.n, avg: r1(x.avg) })),
  });
});

/** รายละเอียดสำหรับผู้ดูแล: ข้อเสนอแนะรายคน พร้อมผู้ตอบ (ถ้าล็อกอิน) — ?format=csv */
export const surveyAdmin = new Hono<AppEnv>();
surveyAdmin.get('/', requireRole(['admin']), async (c) => {
  const q = c.req.query();
  const limit = Math.min(Math.max(Number(q.limit) || 200, 1), q.format === 'csv' ? 20000 : 1000);
  const { results } = await c.env.DB
    .prepare(`SELECT r.at, r.grp, r.q1, r.q2, r.q3, r.q4, r.q5, r.overall, r.comment, u.username, u.fullname, r.line_user_id
              FROM survey_responses r LEFT JOIN users u ON u.id = r.user_id ORDER BY r.id DESC LIMIT ${limit}`)
    .all<any>();
  if (q.format === 'csv') {
    const cols = ['at', 'grp', 'q1', 'q2', 'q3', 'q4', 'q5', 'overall', 'comment', 'username', 'line_user_id'];
    const esc = (v: unknown) => { let s = String(v ?? ''); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const head = ['เวลา', 'กลุ่มผู้ใช้', ...QUESTIONS.map(([, t]) => t), 'พึงพอใจโดยรวม', 'ข้อเสนอแนะ', 'ผู้ตอบ (ถ้าล็อกอิน)', 'LINE ID'];
    const body = '\uFEFF' + [head.map(esc).join(','), ...results.map((r) => cols.map((k) => esc(r[k])).join(','))].join('\r\n');
    return new Response(body, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="survey.csv"', 'Cache-Control': 'no-store' } });
  }
  return c.json({ rows: results });
});
