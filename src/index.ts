import { Hono } from 'hono';
import type { AppEnv, Env } from './types';
import { sameOrigin } from './lib/auth';
import { escalateSos, processPushJobs } from './lib/push';
import { ingestThaiwater, refreshSources } from './lib/sources';
import pub from './routes/public';
import { adminRoutes, authRoutes } from './routes/admin';
import rpc, { imageRoute } from './rpc';
import line from './routes/line';
import schoolsAdmin from './routes/schools';
import { surveyAdmin, surveyPublic } from './routes/survey';
import { syncExport } from './rpc/dash';
import { sniff } from './rpc/reports';
import { safeEqual } from './lib/util';

const app = new Hono<AppEnv>();

app.use('/api/*', sameOrigin);
app.use('/api/*', async (c, next) => {
  await next();
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
});

app.onError((err, c) => {
  console.error('api_error', c.req.method, c.req.path, err);
  return c.json({ error: 'server_error', message: 'เกิดข้อผิดพลาดในระบบ' }, 500);
});

// ตรวจสุขภาพระบบ
app.get('/api/health', async (c) => {
  const checks: Record<string, string> = {};
  try {
    const r = await c.env.DB.prepare("SELECT value FROM settings WHERE key = 'schema_version'").first<{ value: string }>();
    checks.d1 = r ? `ok (schema ${r.value})` : 'ok (ยังไม่ migrate)';
  } catch (e) {
    checks.d1 = 'error: ' + (e as Error).message;
  }
  try {
    await c.env.KV.get('health');
    checks.kv = 'ok';
  } catch (e) {
    checks.kv = 'error: ' + (e as Error).message;
  }
  try {
    await c.env.IMAGES.head('health');
    checks.r2 = 'ok';
  } catch (e) {
    checks.r2 = 'error: ' + (e as Error).message;
  }
  checks.vapid = c.env.VAPID_PUBLIC_KEY && c.env.VAPID_PRIVATE_JWK ? 'ok' : 'missing';
  checks.session_secret = c.env.SESSION_SECRET ? 'ok' : 'missing';
  const ok = Object.values(checks).every((v) => v.startsWith('ok'));
  return c.json({ ok, app: c.env.APP_NAME, time: new Date().toISOString(), checks }, ok ? 200 : 503);
});

app.route('/api', pub);
app.route('/api/survey', surveyPublic);
app.route('/api/admin/survey', surveyAdmin);
app.route('/api/auth/line', line);
app.route('/api/admin/schools', schoolsAdmin);
app.route('/api/auth', authRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/rpc', rpc);

// ซิงก์ข้อมูลรายงานลง Google Sheets: สคริปต์ใน Sheet เรียกด้วย Authorization: Bearer <SHEETS_SYNC_KEY>
app.use('/api/sync/*', async (c, next) => {
  const key = c.env.SHEETS_SYNC_KEY || '';
  const auth = c.req.header('authorization') || '';
  if (key.length < 32 || !safeEqual(auth, 'Bearer ' + key)) return c.json({ error: 'unauthorized' }, 401);
  await next();
});
app.get('/api/sync/reports', async (c) => c.json(await syncExport(c.env.DB)));

// ข้อมูลน้ำ/ฝนจาก ThaiWater ที่ Apps Script ส่งต่อมา (legacy/gas/ThaiWaterRelay.gs) → ใช้ออกประกาศเตือนอัตโนมัติ
app.post('/api/sync/thaiwater', async (c) => {
  const body = await c.req.json<any>().catch(() => null);
  if (!body) return c.json({ ok: false, message: 'json' }, 400);
  const r = await ingestThaiwater(c.env, body);
  c.executionCtx.waitUntil(processPushJobs(c.env));
  return c.json(r, r.ok ? 200 : 422);
});

// ย้ายรูปเดิมจาก Google Drive: สคริปต์ Apps Script (legacy/gas/MigrateImages.gs) ขอรายการโฟลเดอร์ แล้วส่งรูปทีละไฟล์
app.get('/api/sync/image-folders', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT r.id AS report_id, r.legacy_image_folder_id AS folder_id,
            (SELECT COUNT(*) FROM report_images i WHERE i.report_id = r.id) AS images
     FROM reports r WHERE r.legacy_image_folder_id IS NOT NULL AND r.legacy_image_folder_id <> ''`
  ).all();
  const { results: done } = await c.env.DB.prepare('SELECT legacy_file_id FROM report_images WHERE legacy_file_id IS NOT NULL').all<{ legacy_file_id: string }>();
  return c.json({ folders: results, imported: done.map((d) => d.legacy_file_id) });
});
// สำรองรูปลง Drive: สคริปต์ legacy/gas/BackupImages.gs ขอรายการรูปใหม่ตามลำดับเวลา แล้วดาวน์โหลดจาก /api/images/<id>
app.get('/api/sync/images-since', async (c) => {
  const since = String(c.req.query('since') || '');
  const after = String(c.req.query('after') || '');
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.report_id, i.name, i.content_type, i.size, i.created_at,
            r.school_name, r.district, r.report_date
     FROM report_images i JOIN reports r ON r.id = i.report_id
     WHERE i.created_by <> 'migration' AND (i.created_at > ? OR (i.created_at = ? AND i.id > ?))
     ORDER BY i.created_at, i.id LIMIT 100`
  ).bind(since, since, after).all();
  return c.json({ images: results });
});
app.post('/api/sync/images', async (c) => {
  const reportId = String(c.req.header('x-report-id') || '');
  const fileId = String(c.req.header('x-file-id') || '').slice(0, 100);
  const name = decodeURIComponent(String(c.req.header('x-file-name') || 'image')).replace(/[^\w\u0E00-\u0E7F\- .]/g, '_').slice(0, 100);
  if (!reportId || !fileId) return c.json({ ok: false, message: 'missing headers' }, 400);
  const r = await c.env.DB.prepare('SELECT id FROM reports WHERE id = ?').bind(reportId).first();
  if (!r) return c.json({ ok: false, message: 'report not found' }, 404);
  if (await c.env.DB.prepare('SELECT id FROM report_images WHERE legacy_file_id = ?').bind(fileId).first()) return c.json({ ok: true, skipped: true });
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (!bytes.length || bytes.length > 15 * 1048576) return c.json({ ok: false, message: 'size' }, 400);
  const type = sniff(bytes);
  if (!type) return c.json({ ok: false, message: 'not an image' }, 400);
  const id = crypto.randomUUID();
  const key = `img/${id}`;
  await c.env.IMAGES.put(key, bytes, {
    httpMetadata: { contentType: type, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { report: reportId, legacy: fileId },
  });
  await c.env.DB.prepare(
    'INSERT INTO report_images (id, report_id, r2_key, content_type, size, created_by, name, legacy_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, reportId, key, type, bytes.length, 'migration', name, fileId).run();
  return c.json({ ok: true, id });
});
app.route('/api/images', imageRoute);
app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    // ทุก 10 นาที: ดึงข้อมูลภายนอก / ทุกนาที: ส่ง Push ที่ค้างในคิว
    if (event.cron === '*/10 * * * *') {
      ctx.waitUntil(
        refreshSources(env).then(async (r) => {
          console.log('refresh', JSON.stringify(r));
          const now = Date.now();
          await env.DB.batch([
            env.DB.prepare("DELETE FROM cache WHERE expires_at IS NOT NULL AND expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')"),
            env.DB.prepare('DELETE FROM sessions WHERE expires_at < ? OR last_seen + idle_sec * 1000 < ?').bind(now, now),
            env.DB.prepare('DELETE FROM counters WHERE expires_at < ?').bind(now),
            env.DB.prepare("DELETE FROM usage_log WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-180 days')"),
            // SOS เก่ากว่า 90 วัน: ลบข้อมูลส่วนบุคคล เหลือเฉพาะข้อมูลเชิงสถิติ (ตรงกับประกาศใน public/privacy.html)
            env.DB.prepare(
              `UPDATE sos_requests SET phone = NULL, name = NULL, note = NULL, lat = NULL, lng = NULL, accuracy_m = NULL, ip_hash = NULL,
                 user_id = NULL, client_id = NULL, anonymized_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE anonymized_at IS NULL AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days')`
            ),
          ]);
          await processPushJobs(env);
        })
      );
    } else {
      ctx.waitUntil(escalateSos(env).then(() => processPushJobs(env)));
    }
  },
} satisfies ExportedHandler<Env>;
