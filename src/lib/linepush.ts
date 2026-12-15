/* ส่งข้อความหาผู้ใช้ทาง LINE Official Account (Messaging API)
   ต้องเป็น OA ที่อยู่ใน Provider เดียวกับ LINE Login channel (user id จึงตรงกัน) และผู้ใช้ต้องเพิ่ม OA เป็นเพื่อนแล้ว
   ตั้งค่า: secret LINE_MESSAGING_TOKEN (Channel access token แบบ long-lived) — ไม่ตั้ง = ไม่ส่ง */
import type { Env } from '../types';

export async function linePush(env: Env, to: string | null | undefined, text: string): Promise<boolean> {
  if (!env.LINE_MESSAGING_TOKEN || !to) return false;
  try {
    const r = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.LINE_MESSAGING_TOKEN },
      body: JSON.stringify({ to, messages: [{ type: 'text', text: text.slice(0, 4900) }] }),
    });
    if (!r.ok) console.warn('line_push_failed', r.status);
    return r.ok;
  } catch (e) {
    console.warn('line_push_error', String(e));
    return false;
  }
}

const ROLE_TH: Record<string, string> = {
  reporter: 'ผู้รายงาน', school: 'สถานศึกษา/หน่วยงาน', affiliation: 'สังกัด', district: 'อำเภอ', province: 'จังหวัด', admin: 'ผู้ดูแลระบบ',
};

export function approvalMessage(appName: string, origin: string, approved: boolean, role?: string) {
  return approved
    ? `${appName}\nบัญชีของท่านได้รับการอนุมัติแล้ว (บทบาท: ${ROLE_TH[role || ''] || role || '-'})\nเข้าสู่ระบบด้วย LINE ได้ที่ ${origin}/report`
    : `${appName}\nคำขอลงทะเบียนของท่านไม่ได้รับการอนุมัติ หากมีข้อสงสัยกรุณาติดต่อผู้ดูแลระบบ`;
}
