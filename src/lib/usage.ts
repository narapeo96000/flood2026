/* บันทึกการใช้งาน (usage_log): ใครทำอะไร เมื่อไร จากที่ไหน + LINE ID ถ้าเข้าด้วย LINE
   ไม่เก็บรหัสผ่าน/โทเค็น — รายละเอียดเก็บเฉพาะรหัสอ้างอิงและชื่อฟิลด์ที่ส่ง */
const SKIP = new Set(['checkSession', 'cookieSession', 'getPublicToken', 'getNotifications', 'markNotificationRead']);
const NO_ARGS = new Set(['login', 'changePassword', 'addUser', 'updateUser', 'saveSetting']);

export interface Actor { userId: string; username: string; role: string; via?: string }

export function summarizeArgs(fn: string, args: unknown[]): string {
  if (NO_ARGS.has(fn)) return '';
  const out: string[] = [];
  for (const a of args.slice(1)) {          // args[0] = token
    if (typeof a === 'string' && a.length <= 64) out.push(a);
    else if (typeof a === 'number') out.push(String(a));
    else if (a && typeof a === 'object' && !Array.isArray(a)) out.push('{' + Object.keys(a as object).slice(0, 12).join(',') + '}');
    else if (Array.isArray(a)) out.push('[' + a.length + ']');
  }
  return out.join(' | ').slice(0, 300);
}

export async function logUsage(
  db: D1Database,
  e: { actor?: Actor | null; action: string; detail?: string; ok?: boolean; ip?: string; ua?: string; lineId?: string | null; via?: string }
) {
  if (SKIP.has(e.action)) return;
  const a = e.actor;
  const uid = a && a.userId !== 'public' ? a.userId : null;
  try {
    await db
      .prepare(
        `INSERT INTO usage_log (user_id, username, role, line_user_id, line_name, auth_via, action, detail, ok, ip, ua)
         VALUES (?, ?, ?, COALESCE(?, (SELECT line_user_id FROM users WHERE id = ?)), (SELECT line_name FROM users WHERE id = ?), ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        uid, a?.username || null, a?.role || null, e.lineId || null, uid, uid,
        e.via || a?.via || (uid ? 'password' : 'public'), e.action.slice(0, 60), (e.detail || '').slice(0, 300) || null,
        e.ok === false ? 0 : 1, e.ip || null, (e.ua || '').slice(0, 200) || null
      )
      .run();
  } catch (err) {
    console.error('usage_log', err);   // ห้ามให้การบันทึก log ทำให้คำขอจริงล้มเหลว
  }
}
