export const enc = new TextEncoder();

export function b64url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function newId(prefix = ''): string {
  return prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export const nowIso = () => new Date().toISOString();

export function str(v: unknown, max = 500): string {
  return String(v ?? '').trim().slice(0, max);
}

export function num(v: unknown, min?: number, max?: number): number | null {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  if (!Number.isFinite(n)) return null;
  if (min !== undefined && n < min) return null;
  if (max !== undefined && n > max) return null;
  return n;
}

/** จำกัดจำนวนครั้งด้วย KV (นับแบบหน้าต่างเวลาคงที่) คืน true ถ้ายังไม่เกิน */
export async function rateLimit(kv: KVNamespace, key: string, limit: number, windowSec: number): Promise<boolean> {
  const k = 'rl:' + key + ':' + Math.floor(Date.now() / 1000 / windowSec);
  const n = Number((await kv.get(k)) || 0);
  if (n >= limit) return false;
  // KV เขียนไม่ได้ (เกินโควตา หรือเขียน key เดิมถี่กว่า 1 ครั้ง/วินาที) ต้องไม่ทำให้คำขอจริงล้มเหลว
  try { await kv.put(k, String(n + 1), { expirationTtl: Math.max(60, windowSec * 2) }); } catch (e) { console.warn('rate_kv', String(e)); }
  return true;
}

export function clientIp(req: Request): string {
  return req.headers.get('cf-connecting-ip') || '0.0.0.0';
}
