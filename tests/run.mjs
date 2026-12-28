/* ชุดทดสอบอัตโนมัติ: npm test
   สร้างฐานข้อมูลจำลองใหม่ใน .wrangler/test-state (ไม่แตะฐานข้อมูลจริง) เปิด wrangler dev แล้วเรียก API จริงทุกบทบาท
   ข้อมูลทั้งหมดเป็นข้อมูลสมมติ รหัสผ่านสุ่มใหม่ทุกครั้ง · ใส่ --keep เพื่อเปิดเซิร์ฟเวอร์ค้างไว้ตรวจหน้าจอ */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const STATE = join(ROOT, '.wrangler', 'test-state');
const KEEP = process.argv.includes('--keep');
const PORT = 8798, B = `http://localhost:${PORT}`;
const WRANGLER = join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const SYNC_KEY = randomBytes(24).toString('hex'), PW = 'T' + randomBytes(9).toString('hex');
const PROV = 'นราธิวาส';

let pass = 0;
const fails = [];
const check = (name, ok, got) => { if (ok) pass++; else { fails.push(name); console.log('  ✗', name, got === undefined ? '' : '→ ' + JSON.stringify(got)?.slice(0, 200)); } };
const wr = (...a) => {
  const r = spawnSync(process.execPath, [WRANGLER, ...a, '--local', '--persist-to', STATE], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, CI: '1' } });
  if (r.status !== 0) throw new Error('wrangler ' + a.join(' ') + '\n' + r.stdout + r.stderr);
  return r.stdout;
};
const sql = (cmd) => JSON.parse(wr('d1', 'execute', 'flood2026', '--json', '--command', cmd))[0].results;
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

/* ---------- เตรียมฐานข้อมูลจำลอง ---------- */
rmSync(STATE, { recursive: true, force: true });
mkdirSync(STATE, { recursive: true });
wr('d1', 'migrations', 'apply', 'flood2026');
const q = (v) => (v === null ? 'NULL' : typeof v === 'number' ? v : `'${String(v).replace(/'/g, "''")}'`);
const seed = [];
const ins = (t, o) => seed.push(`INSERT INTO ${t} (${Object.keys(o)}) VALUES (${Object.values(o).map(q)});`);
const kp = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const subKey = Buffer.from(await webcrypto.subtle.exportKey('raw', kp.publicKey)).toString('base64url');
const D = ['ระแงะ', 'ตากใบ', 'แว้ง'];
for (let i = 1; i <= 30; i++) ins('schools', { id: 's' + i, name: 'โรงเรียนทดสอบ ' + i, school_code: 'T' + i, place_type: 'โรงเรียน', province: PROV, district: D[i % 3], affiliation_id: 'สพป.นธ 1', lat: i === 9 ? null : 6.2, lng: i === 9 ? null : 101.8 });
const hash = createHash('sha256').update(PW).digest('hex');
for (const [u, role, district, school_id, affiliation_id] of [
  ['t_admin', 'admin', null, null, null], ['t_aff', 'affiliation', null, null, 'สพป.นธ 1'], ['t_prov', 'province', null, null, null],
  ['t_dist', 'district', 'ระแงะ', null, null], ['t_dist2', 'district', 'แว้ง', null, null], ['t_school', 'school', 'ระแงะ', 's3', null],
  ['t_school0', 'school', 'ระแงะ', null, null], ['t_rep', 'reporter', null, null, null],
]) ins('users', { id: u, username: u, password_hash: hash, fullname: 'ทดสอบ ' + u, role, province: PROV, district, school_id, affiliation_id, status: 'active' });
const SUBS = 60;
for (let i = 0; i < SUBS; i++) ins('push_subscriptions', {
  id: 'ps_' + String(i).padStart(3, '0'), endpoint: 'https://localhost:9/' + i, p256dh: subKey, auth: randomBytes(16).toString('base64url'),
  user_id: i === 0 ? 't_dist' : i === 1 ? 't_prov' : i === 2 ? 't_school' : null, prefs: i === 1 ? '{"alerts":true,"sos":false}' : '{"alerts":true}',
});
const old = new Date(Date.now() - 100 * 864e5).toISOString();
ins('sos_requests', { id: 'sos_old', client_id: 'old', phone: '0800000099', name: 'เก่า', lat: 6.3, lng: 101.7, status: 'resolved', created_at: old });
ins('sos_requests', { id: 'sos_wait', client_id: 'wait', phone: '0800000098', needs: '[]', status: 'new', created_at: new Date(Date.now() - 12 * 60e3).toISOString() });
writeFileSync(join(STATE, 'seed.sql'), seed.join('\n'));
wr('d1', 'execute', 'flood2026', '--file', join(STATE, 'seed.sql'));

const vk = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
const vars = {
  SHEETS_SYNC_KEY: SYNC_KEY, SESSION_SECRET: randomBytes(16).toString('hex'),
  VAPID_PUBLIC_KEY: Buffer.from(await webcrypto.subtle.exportKey('raw', vk.publicKey)).toString('base64url'),
  VAPID_PRIVATE_JWK: JSON.stringify(await webcrypto.subtle.exportKey('jwk', vk.privateKey)),
};
// ใช้ไฟล์ตัวแปรของชุดทดสอบ ไม่อ่าน .dev.vars ของเครื่อง
writeFileSync(join(STATE, 'test.env'), Object.entries(vars).map(([k, v]) => `${k}='${v}'`).join('\n'));
const srv = spawn(process.execPath, [WRANGLER, 'dev', '--local', '--persist-to', STATE, '--port', String(PORT), '--test-scheduled', '--show-interactive-dev-session=false',
  '--env-file', join(STATE, 'test.env')], { cwd: ROOT, env: { ...process.env, CI: '1' } });
let srvLog = '';
srv.stdout.on('data', (d) => (srvLog += d)); srv.stderr.on('data', (d) => (srvLog += d));
const stop = () => { if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(srv.pid), '/T', '/F']); else srv.kill(); };

const H = { 'Content-Type': 'application/json', Origin: B };
const call = async (path, o = {}) => { const r = await fetch(B + path, { ...o, headers: { ...H, ...o.headers }, body: o.body ? JSON.stringify(o.body) : undefined }); return { status: r.status, j: await r.json().catch(() => null) }; };
const rpc = async (fn, ...args) => (await call('/api/rpc/' + fn, { method: 'POST', body: { args } })).j;
const cron = (c) => fetch(`${B}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent(c).replace(/%20/g, '+')}`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(B + '/api/health')).ok; } catch { await wait(500); } }
  if (!up) throw new Error('เปิดเซิร์ฟเวอร์ไม่สำเร็จ\n' + srvLog);

  const tok = {}, roles = ['t_admin', 't_aff', 't_prov', 't_dist', 't_dist2', 't_school', 't_school0', 't_rep'];
  await Promise.all(roles.map(async (u) => { tok[u] = (await rpc('login', u, PW)).result?.token; }));
  tok.public = (await rpc('getPublicToken')).result.token;
  check('ทุกบทบาทเข้าสู่ระบบได้', roles.every((u) => tok[u]), Object.keys(tok));
  const as = (u) => ({ Cookie: 'fc_sess=' + tok[u] });
  const mk = (o = {}) => ({ school_id: 's3', school_name: 'x', province: PROV, district: 'ระแงะ', place_type: 'โรงเรียน', water_level_cm: 70, affected_students: 100, teaching_status: 'หยุดทำการสอน', report_date: day(0), ...o });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  console.log('รายงาน: สิทธิ์');
  const id = {};
  for (const u of roles) {
    // t_dist2 (แว้ง) รายงานหน่วยงานในระแงะ = นอกพื้นที่ตน แต่ยังต้องเห็นรายงานที่ตนบันทึก
    id[u] = (await rpc('createReport', tok[u], mk())).result?.reportId;
    const [g, i, d] = await Promise.all([rpc('getReport', tok[u], id[u]), rpc('uploadImages', tok[u], id[u], [{ name: 'a.png', type: 'image/png', data: png }]), rpc('saveDamages', tok[u], id[u], [{ item_name: 'a', quantity: 1, unit_price: 100 }])]);
    check(`${u}: สร้าง อ่าน แนบรูป บันทึกความเสียหาย`, id[u] && g.result?.id && i.result?.success && d.result?.success, [g.error, i, d]);
  }
  check('ผู้ไม่เข้าสู่ระบบสร้างรายงานไม่ได้', !(await rpc('createReport', tok.public, mk())).ok);
  const denied = async (u, fn, ...a) => { const r = await rpc(fn, tok[u], ...a); check(`${u} ทำ ${fn} ไม่ได้`, !r.ok || r.result?.success === false, r); };
  await Promise.all([
    denied('t_rep', 'getReport', id.t_admin), denied('t_dist2', 'getReport', id.t_admin), denied('public', 'getReport', id.t_admin),
    denied('t_dist', 'updateReport', id.t_admin, { water_level_cm: 1 }), denied('t_prov', 'deleteReport', id.t_admin), denied('t_aff', 'approveReport', id.t_admin, 'approved'),
    denied('t_school', 'approveReport', id.t_admin, 'approved'), denied('t_rep', 'getUsers'), denied('t_dist', 'updateUser', 't_rep', { role: 'admin' }),
    denied('t_dist2', 'approveReport', id.t_admin, 'approved'), denied('t_dist', 'approveReport', id.t_dist, 'approved'),
  ]);
  check('อำเภอรับเรื่องในพื้นที่ตนได้', (await rpc('approveReport', tok.t_dist, id.t_rep, 'approved')).result?.success);
  check('จังหวัดรับเรื่องได้', (await rpc('approveReport', tok.t_prov, id.t_school, 'approved')).result?.success);
  check('รับเรื่องแล้ว ผู้รายงานแก้ไม่ได้', !(await rpc('updateReport', tok.t_rep, id.t_rep, { water_level_cm: 0 })).ok);

  console.log('รายงาน: กันซ้ำ และการนับยอด');
  const stats = async (u = 't_admin') => (await rpc('getStats', tok[u])).result;
  const s1 = await stats();
  check('8 รายงานของหน่วยงานเดียว = 1 แห่ง 100 คน ความเสียหาย 100', s1.totalReports === 8 && s1.totalPlaces === 1 && s1.totalStudents === 100 && s1.totalDamage === 100 && s1.severeCount === 1, s1);
  const cid = crypto.randomUUID();
  const same = await Promise.all([1, 2, 3].map(() => rpc('createReport', tok.t_rep, mk({ school_id: 's9', lat: 6.25, lng: 101.75, client_id: cid }))));
  check('ส่งซ้ำด้วยรหัสเดิม 3 ครั้ง = 1 รายงาน', new Set(same.map((r) => r.result?.reportId)).size === 1 && (await stats()).totalReports === 9, same);
  check('รหัสเดิมจากบัญชีอื่นไม่ได้รายงานของผู้อื่น', (await rpc('createReport', tok.t_aff, mk({ client_id: cid }))).result?.reportId !== same[0].result.reportId);
  await rpc('approveReport', tok.t_admin, same[0].result.reportId, 'approved');
  const unit9 = (await rpc('getSchools', tok.t_admin)).result.find((x) => x.id === 's9');
  check('รับเรื่องแล้วเติมพิกัดที่ว่างในทะเบียน', unit9.lat === 6.25 && unit9.lng === 101.75, unit9);
  await rpc('createReport', tok.t_rep, mk({ school_id: 's12', report_date: day(-40) }));
  await rpc('createReport', tok.t_rep, mk({ school_id: 's15', report_date: day(-5), flood_start: day(-9), flood_end: day(-3) }));
  const s2 = await stats();
  check('รายงานเกิน 30 วัน หรือน้ำลดแล้ว ไม่นับเป็นสถานการณ์ปัจจุบัน', s2.totalPlaces === 2, s2);
  check('แผนที่: จุดเดียวต่อหน่วยงาน', (await rpc('getMapData', tok.t_admin)).result.length === 2);
  const pub = (await call('/api/flood-summary')).j;
  check('หน้าประชาชน: เฉพาะที่รับเรื่องแล้ว และไม่มีข้อมูลผู้รายงาน', pub.stats.totalPlaces === 2 && !JSON.stringify(pub).includes('ทดสอบ t_'), pub.stats);

  console.log('รายงาน: ตรวจข้อมูล');
  const bad = async (name, o) => { const r = await rpc('createReport', tok.t_rep, mk(o)); check(name, r.result?.success === false && r.result.message, r); };
  await Promise.all([
    bad('วันที่ 31 ก.พ.', { report_date: day(0).slice(0, 4) + '-02-31' }), bad('ปี 1999', { report_date: '1999-01-01' }), bad('วันในอนาคต', { report_date: day(5) }),
    bad('ไม่มีชื่อหน่วยงาน', { school_id: '', school_name: '' }), bad('วันสิ้นสุดก่อนวันเริ่ม', { flood_start: day(-1), flood_end: day(-2) }), bad('พิกัดนอกประเทศ', { lat: 40, lng: 10 }),
  ]);
  check('บทบาทสถานศึกษาต้องมีหน่วยงาน', (await rpc('updateUser', tok.t_admin, 't_school0', { fullname: 'ก' })).result?.success === false);
  check('เพิ่มผู้ใช้สถานศึกษาโดยไม่เลือกหน่วยงานไม่ได้', (await rpc('addUser', tok.t_admin, { username: 'new1', fullname: 'ก', role: 'school', password: PW })).result?.success === false);

  console.log('SOS');
  const sos = (o = {}, h) => call('/api/sos', { method: 'POST', headers: h, body: { client_id: crypto.randomUUID(), phone: '0800000000', lat: 6.297, lng: 101.724, needs: ['อพยพ'], ...o } });
  const al = await call('/api/admin/alerts', { method: 'POST', headers: as('t_admin'), body: { level: 'severe', title: 'ทดสอบ', message: 'ทดสอบ', districts: [] } });
  check('ออกประกาศได้', al.status === 200, al);
  const c1 = crypto.randomUUID(), asked = new Date(Date.now() - 3600e3).toISOString();
  const first = await sos({ client_id: c1, created_at: asked });
  check('ส่ง SOS ได้ และบอกว่ามีเจ้าหน้าที่ได้รับแจ้ง', first.status === 200 && first.j.notified === true, first);
  check('ส่งซ้ำรหัสเดิม = คำขอเดิม', (await sos({ client_id: c1 })).j.duplicate === true);
  const many = await Promise.all(Array.from({ length: 30 }, (_, i) => sos({ phone: '08100000' + (10 + i) })));
  check('ผู้ประสบภัย 30 คนหลัง IP เดียวกันส่งได้ทุกคน', many.every((r) => r.status === 200), many.map((r) => r.status));
  const spam = []; for (let i = 0; i < 7; i++) spam.push((await sos({ phone: '0820000000' })).status);
  check('เบอร์เดียวกันส่งถี่ถูกจำกัดที่ครั้งที่ 6', spam.join() === '200,200,200,200,200,429,429', spam);
  check('ไม่มีทั้งเบอร์และพิกัด → 400', (await sos({ phone: '', lat: null, lng: null })).status === 400);
  const list = (await call('/api/admin/sos', { headers: as('t_dist') })).j;
  const mine = list.sos.find((x) => x.client_id === c1);
  check('เก็บเวลาที่กดขอจริง', mine?.requested_at === asked, mine);
  check('นับเครื่องที่รับ SOS (ไม่รวมคนที่ปิดเองและสถานศึกษา)', list.devices === 1, list.devices);
  const patch = (u, sid) => call('/api/admin/sos/' + sid, { method: 'PATCH', headers: as(u), body: { status: 'acknowledged' } });
  check('รหัส SOS ที่ไม่มีจริง → 404', (await patch('t_admin', 'nope')).status === 404);
  check('อำเภอที่อยู่ไกลไม่เห็นและแก้ SOS ไม่ได้', !(await call('/api/admin/sos', { headers: as('t_dist2') })).j.sos.some((x) => x.client_id === c1) && (await patch('t_dist2', mine.id)).status === 403);
  check('อำเภอเจ้าของพื้นที่รับเรื่องได้', (await patch('t_dist', mine.id)).status === 200);
  check('ผู้ขอเห็นสถานะรับเรื่องแล้ว', (await call('/api/sos/status/' + c1)).j.status === 'acknowledged');
  check('ผู้ไม่เข้าสู่ระบบเปิดรายการ SOS ไม่ได้', (await call('/api/admin/sos')).status === 401);

  console.log('คิวแจ้งเตือน');
  // เรียกคิวซ้อนกันตั้งใจ แล้วรอจนหมดคิว (ปลายทางจำลองปิดอยู่ ทุกครั้งจึงนับเป็น failed)
  let js = [];
  for (let i = 0; i < 12; i++) {
    for (let k = 0; k < 4; k++) await Promise.all([cron('* * * * *'), cron('* * * * *'), wait(400)]);
    js = sql("SELECT kind, status, sent, failed, removed, (SELECT escalations FROM sos_requests WHERE id = 'sos_wait') AS esc FROM push_jobs");
    if (js.every((x) => x.status === 'done')) break;
  }
  const a1 = js.find((x) => x.kind === 'alert');
  check('ประกาศส่งครบทุกเครื่อง เครื่องละครั้งแม้คิวทำงานพร้อมกัน', a1.status === 'done' && a1.sent + a1.failed + a1.removed === SUBS, a1);
  check('SOS ทุกงานส่งถึงเจ้าหน้าที่งานละ 1 เครื่อง', js.filter((x) => x.kind === 'sos').every((x) => x.status === 'done' && x.failed + x.sent + x.removed === 1), js.filter((x) => x.kind === 'sos'));
  check('SOS ที่ไม่มีผู้รับเรื่อง 12 นาที แจ้งซ้ำ 1 ครั้ง', js[0].esc === 1, js[0].esc);

  console.log('ข้อมูลน้ำและการลบข้อมูลส่วนบุคคล');
  const now = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
  const g = { province_code: '96', amphoe_name: { th: 'ระแงะ' }, tumbon_name: { th: 'x' } };
  const rainBody = { water: null, rain: { data: [
    { geocode: g, station: { id: 1, tele_station_name: { th: 'สถานีสด' }, tele_station_lat: 6.2, tele_station_long: 101.7 }, rain_24h: 200, rain_1h: 5, rainfall_datetime: now },
    { geocode: { ...g, amphoe_name: { th: 'แว้ง' } }, station: { id: 2, tele_station_name: { th: 'สถานีค้าง' }, tele_station_lat: 5.9, tele_station_long: 101.8 }, rain_24h: 300, rain_1h: 5, rainfall_datetime: '2026-01-01 10:00' },
  ] } };
  check('ช่องรับข้อมูลน้ำต้องมีกุญแจ', (await call('/api/sync/thaiwater', { method: 'POST', body: rainBody })).status === 401);
  const tw = await call('/api/sync/thaiwater', { method: 'POST', headers: { Authorization: 'Bearer ' + SYNC_KEY }, body: rainBody });
  check('รับข้อมูลฝนได้', tw.status === 200 && tw.j.rain === 2, tw);
  const alerts = JSON.stringify((await call('/api/alerts')).j);
  check('ฝนหนักออกประกาศอัตโนมัติ และไม่ใช้ข้อมูลเก่าค้าง', alerts.includes('สถานีสด') && !alerts.includes('สถานีค้าง'), alerts);
  await cron('*/10 * * * *'); await wait(2500);
  const o = sql("SELECT phone, name, lat, status, anonymized_at, (SELECT COUNT(*) FROM sos_requests WHERE phone IS NULL) AS n FROM sos_requests WHERE id = 'sos_old'")[0];
  check('SOS เกิน 90 วันถูกลบข้อมูลส่วนบุคคล แต่ยังนับสถิติได้', o.phone === null && o.name === null && o.lat === null && o.status === 'resolved' && o.anonymized_at, o);
  check('SOS ใหม่ไม่ถูกลบ', o.n === 1);

  console.log(`\nผ่าน ${pass} ข้อ · ไม่ผ่าน ${fails.length} ข้อ`);
  if (KEEP) { writeFileSync(join(STATE, 'tokens.json'), JSON.stringify(tok)); console.log(`เปิดค้างไว้ที่ ${B}`); await new Promise(() => {}); }
} catch (e) {
  fails.push('error');
  console.error(e, '\n', srvLog.slice(-1500));
} finally {
  if (!KEEP) { stop(); await wait(500); try { rmSync(STATE, { recursive: true, force: true }); } catch {} }
}
process.exit(fails.length ? 1 : 0);
