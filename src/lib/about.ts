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

const ALLOWED_TAGS = new Set(['p', 'br', 'strong', 'b', 'em', 'i', 'u', 's', 'ul', 'ol', 'li', 'a', 'h2', 'h3', 'h4', 'blockquote']);
const escText = (s: string) => s.replace(/&(?!(?:amp|lt|gt|quot|#\d+|nbsp);)/g, '&amp;').replace(/</g, '&lt;');

/** ข้อความจาก CKEditor → HTML ที่ปลอดภัย (อนุญาตเฉพาะแท็กจัดรูปแบบพื้นฐาน, ลิงก์ผ่าน safeLink) ข้อความล้วนเดิมแปลงบรรทัดใหม่เป็น <br> */
export function sanitizeRich(v: unknown, max: number): string {
  let s = String(v ?? '').replace(/\r\n/g, '\n').trim();
  if (!s) return '';
  if (!/<[a-z!\/]/i.test(s)) {
    return s.slice(0, max).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
  }
  s = s.replace(/<(script|style|iframe|object|embed|svg|math)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/<!--[\s\S]*?-->/g, '');
  const out: string[] = [];
  let last = 0;
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    out.push(escText(s.slice(last, m.index)));
    last = re.lastIndex;
    const tag = m[2].toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) continue;
    if (m[1]) { if (tag !== 'br') out.push('</' + tag + '>'); continue; }
    if (tag === 'a') {
      const h = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[3]);
      const href = h ? safeLink((h[1] ?? h[2] ?? '').replace(/&amp;/g, '&')) : '';
      out.push(href ? '<a href="' + href.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '" target="_blank" rel="noopener noreferrer">' : '<a>');
    } else out.push('<' + tag + '>');
  }
  out.push(escText(s.slice(last)));
  return out.join('').slice(0, max);
}

export function sanitizeAbout(raw: any): About {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    org: clip(r.org, 120) || ABOUT_DEFAULT.org,
    contact_text: sanitizeRich(r.contact_text, 4000),
    contact_label: clip(r.contact_label, 40),
    contact_url: safeLink(r.contact_url),
    support_on: r.support_on !== false && r.support_on !== 'false',
    support_text: sanitizeRich(r.support_text, 4000),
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
