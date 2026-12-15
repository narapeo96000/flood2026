import { Hono } from 'hono';

export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  IMAGES: R2Bucket;
  ASSETS: Fetcher;
  APP_NAME: string;
  DEFAULT_PROVINCE: string;
  MAP_CENTER: string;
  RISK_CM: string;
  SEVERE_CM: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_JWK?: string;
  SESSION_SECRET?: string;
}

const app = new Hono<{ Bindings: Env }>();

app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
});

// ตรวจสุขภาพระบบ: เช็กว่า binding ทุกตัวใช้งานได้ (ไม่เปิดเผยค่าลับ)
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

// ค่าตั้งต้นที่หน้าเว็บต้องใช้
app.get('/api/config', (c) => {
  const [lat, lng] = c.env.MAP_CENTER.split(',').map(Number);
  return c.json({
    appName: c.env.APP_NAME,
    province: c.env.DEFAULT_PROVINCE,
    mapCenter: { lat, lng },
    thresholds: { riskCm: Number(c.env.RISK_CM), severeCm: Number(c.env.SEVERE_CM) },
    vapidPublicKey: c.env.VAPID_PUBLIC_KEY ?? null,
  });
});

// สายด่วน (ใช้ได้ตั้งแต่ระยะที่ 0 เพื่อทดสอบ D1)
app.get('/api/hotlines', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, name, phone, district, category FROM hotlines WHERE active = 1 ORDER BY sort_order, name'
  ).all();
  return c.json({ hotlines: results });
});

app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>;
