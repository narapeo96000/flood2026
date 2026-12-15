// สร้างผู้ดูแลระบบ: node scripts/create-admin.mjs <username> "<ชื่อ-สกุล>"
// เขียน SQL ไปที่ .secrets/create-<username>.sql และรหัสผ่านไปที่ .secrets/admin-<username>.txt (ไม่ขึ้น git)
// จากนั้น: npx wrangler d1 execute flood2026 --remote --file .secrets/create-<username>.sql
import { webcrypto as c, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';

const [username = 'admin', fullname = 'ผู้ดูแลระบบ'] = process.argv.slice(2);
const b64u = (b) => Buffer.from(b).toString('base64url');
const password = randomBytes(12).toString('base64url');
const salt = randomBytes(16);
const key = await c.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
const bits = await c.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
const hash = `pbkdf2$100000$${b64u(salt)}$${b64u(bits)}`;
const id = 'u_' + randomUUID().replace(/-/g, '').slice(0, 20);
const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";

mkdirSync('.secrets', { recursive: true });
writeFileSync(
  `.secrets/create-${username}.sql`,
  `INSERT INTO users (id, username, password_hash, fullname, role, province, status) VALUES (${q(id)}, ${q(username)}, ${q(hash)}, ${q(fullname)}, 'admin', 'นราธิวาส', 'active');\n`
);
writeFileSync(`.secrets/admin-${username}.txt`, `username: ${username}\npassword: ${password}\n(เปลี่ยนรหัสผ่านหลังเข้าสู่ระบบครั้งแรก)\n`);
console.log('ok', username);
