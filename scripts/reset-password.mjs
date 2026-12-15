// ตั้งรหัสผ่านใหม่ให้ผู้ใช้ (กรณีลืมรหัสผ่าน admin): node scripts/reset-password.mjs [username]
// พิมพ์รหัสผ่านใหม่ในเครื่องตนเอง (ไม่แสดงบนจอ ไม่บันทึกลงไฟล์) แล้วสคริปต์อัปเดตฐานข้อมูลบน Cloudflare ผ่าน wrangler
// ผลข้างเคียง: ออกจากระบบทุกเครื่องของผู้ใช้นั้น
import { webcrypto as c, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync, unlinkSync, mkdirSync } from 'node:fs';

const username = (process.argv[2] || 'admin').toLowerCase();
if (!/^[a-z0-9._-]{3,64}$/.test(username)) { console.error('ชื่อผู้ใช้ไม่ถูกต้อง'); process.exit(1); }

function ask(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let s = '';
    const on = (ch) => {
      for (const k of ch) {
        if (k === '\r' || k === '\n') { stdin.setRawMode?.(false); stdin.pause(); stdin.off('data', on); process.stdout.write('\n'); return resolve(s); }
        if (k === '\u0003') process.exit(1);               // Ctrl+C
        if (k === '\u007f' || k === '\b') s = s.slice(0, -1);
        else s += k;
      }
    };
    stdin.on('data', on);
  });
}

const p1 = await ask(`รหัสผ่านใหม่ของ ${username} (อย่างน้อย 10 ตัว): `);
if (p1.length < 10) { console.error('รหัสผ่านสั้นเกินไป'); process.exit(1); }
const p2 = await ask('พิมพ์ซ้ำอีกครั้ง: ');
if (p1 !== p2) { console.error('รหัสผ่านไม่ตรงกัน'); process.exit(1); }

const b64u = (b) => Buffer.from(b).toString('base64url');
const salt = randomBytes(16);
const key = await c.subtle.importKey('raw', new TextEncoder().encode(p1), 'PBKDF2', false, ['deriveBits']);
const bits = await c.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
const hash = `pbkdf2$100000$${b64u(salt)}$${b64u(bits)}`;
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

const sql =
  `UPDATE users SET password_hash = ${q(hash)}, session_version = session_version + 1, status = 'active', ` +
  `updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE lower(username) = ${q(username)};\n` +
  `DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE lower(username) = ${q(username)});\n` +
  `DELETE FROM counters WHERE key LIKE ${q('%' + username + '%')};\n` +
  `INSERT INTO audit_log (user_id, action, target) SELECT id, 'password_reset_cli', id FROM users WHERE lower(username) = ${q(username)};\n`;

mkdirSync('.secrets', { recursive: true });
const file = '.secrets/reset-password.sql';
writeFileSync(file, sql);
try {
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'flood2026', '--remote', '--file', file], { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const chk = execFileSync('npx', ['wrangler', 'd1', 'execute', 'flood2026', '--remote', '--json', '--command',
    `"SELECT COUNT(*) AS n FROM audit_log WHERE action = 'password_reset_cli' AND created_at > '${new Date(Date.now() - 120e3).toISOString()}'"`],
    { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const n = JSON.parse(chk.slice(chk.indexOf('[')))[0].results[0].n;
  console.log(n > 0 ? `ตั้งรหัสผ่านใหม่ให้ ${username} แล้ว — เข้าสู่ระบบได้ทันที` : 'ไม่พบผู้ใช้ ' + username);
} finally {
  unlinkSync(file); // ไฟล์มีแฮชรหัสผ่าน ลบทิ้งทันที
}
