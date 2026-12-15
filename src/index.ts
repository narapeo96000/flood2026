import { Hono } from 'hono';
import type { AppEnv, Env } from './types';
import { sameOrigin } from './lib/auth';
import { processPushJobs } from './lib/push';
import { refreshSources } from './lib/sources';
import pub from './routes/public';
import { adminRoutes, authRoutes } from './routes/admin';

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
app.route('/api/auth', authRoutes);
app.route('/api/admin', adminRoutes);
app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

export default {
  fetch: app.fetch,
  async scheduled(event, env, ctx) {
    // ทุก 10 นาที: ดึงข้อมูลภายนอก / ทุกนาที: ส่ง Push ที่ค้างในคิว
    if (event.cron === '*/10 * * * *') {
      ctx.waitUntil(
        refreshSources(env).then(async (r) => {
          console.log('refresh', JSON.stringify(r));
          await env.DB.prepare("DELETE FROM cache WHERE expires_at IS NOT NULL AND expires_at < strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
          await processPushJobs(env);
        })
      );
    } else {
      ctx.waitUntil(processPushJobs(env));
    }
  },
} satisfies ExportedHandler<Env>;
