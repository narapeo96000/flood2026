/* แคชใน D1 (แทน KV) เพราะ KV แผนฟรีเขียนได้ 1,000 ครั้ง/วัน ส่วน D1 ได้ 100,000 แถว/วัน */
export async function cacheGet<T = any>(db: D1Database, key: string): Promise<T | null> {
  const r = await db
    .prepare("SELECT value FROM cache WHERE key = ? AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    .bind(key)
    .first<{ value: string }>();
  return r ? (JSON.parse(r.value) as T) : null;
}

export async function cachePut(db: D1Database, key: string, value: unknown, ttlSec?: number) {
  const exp = ttlSec ? new Date(Date.now() + ttlSec * 1000).toISOString() : null;
  await db
    .prepare(
      `INSERT INTO cache (key, value, expires_at, updated_at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = excluded.updated_at`
    )
    .bind(key, JSON.stringify(value), exp)
    .run();
}

/** คืน true ครั้งแรก แล้ว false จนกว่าจะพ้นช่วงพัก */
export async function cooldown(db: D1Database, key: string, hours: number): Promise<boolean> {
  if (await cacheGet(db, 'cd:' + key)) return false;
  await cachePut(db, 'cd:' + key, 1, hours * 3600);
  return true;
}
