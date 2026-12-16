/* การ์ด "เกี่ยวกับระบบ · ติดต่อ · สนับสนุนการพัฒนา" ท้ายหน้าตั้งค่า — ผู้ดูแลแก้ได้จาก /admin (settings.key = 'about') */

export interface About {
  org: string;
  contact_text: string;
  contact_label: string;
  contact_url: string;
  support_on: boolean;
  support_text: string;
  support_label: string;
  support_url: string;
  source_url: string;
}

export const ABOUT_DEFAULT: About = {
  org: 'สำนักงานศึกษาธิการจังหวัดนราธิวาส',
  contact_text: 'แจ้งปัญหาการใช้งาน ข้อเสนอแนะ หรือขอบัญชีผู้รายงาน ติดต่อสำนักงานศึกษาธิการจังหวัดนราธิวาส',
  contact_label: '',
  contact_url: '',
  support_on: true,
  support_text: 'ร่วมพัฒนาระบบได้หลายทาง เช่น แจ้งข้อเสนอแนะ ร่วมทดสอบ ร่วมพัฒนาโค้ด หรือสนับสนุนค่าบริการระบบ ติดต่อผู้ดูแลระบบผ่านช่องทางด้านบน',
  support_label: '',
  support_url: '',
  source_url: '',
};

const clip = (v: unknown, n: number) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, n);

/** รับเฉพาะลิงก์ https:, mailto:, tel: (กันลิงก์ javascript: ฯลฯ) */
export function safeLink(v: unknown): string {
  const s = clip(v, 500);
  if (!s) return '';
  if (/^tel:\+?[0-9\-\s]{3,20}$/i.test(s)) return s.replace(/\s/g, '');
  if (/^mailto:[^\s@<>"']+@[^\s@<>"']+$/i.test(s)) return s;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

export function sanitizeAbout(raw: any): About {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    org: clip(r.org, 120) || ABOUT_DEFAULT.org,
    contact_text: clip(r.contact_text, 600),
    contact_label: clip(r.contact_label, 40),
    contact_url: safeLink(r.contact_url),
    support_on: r.support_on !== false && r.support_on !== 'false',
    support_text: clip(r.support_text, 800),
    support_label: clip(r.support_label, 40),
    support_url: safeLink(r.support_url),
    source_url: safeLink(r.source_url),
  };
}

export async function readAbout(db: D1Database): Promise<About> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'about'").first<{ value: string }>();
  if (!row?.value) return { ...ABOUT_DEFAULT };
  try {
    return sanitizeAbout(JSON.parse(row.value));
  } catch {
    return { ...ABOUT_DEFAULT };
  }
}
