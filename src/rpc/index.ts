/* POST /api/rpc/:fn  body: {"args":[...]}  →  {"ok":true,"result":...} | {"ok":false,"error":"..."}
   ชื่อฟังก์ชันและลำดับอาร์กิวเมนต์ตรงกับ google.script.run ของระบบเดิม */
import { Hono } from 'hono';
import type { AppEnv } from '../types';
import { getCookie } from 'hono/cookie';
import { clientIp } from '../lib/util';
import { COOKIE, setSessionCookie } from '../lib/auth';
import { type Ctx, RpcError } from './core';
import * as users from './users';
import * as reports from './reports';
import * as dash from './dash';
import { logUsage, summarizeArgs } from '../lib/usage';

type Fn = (ctx: Ctx, ...args: any[]) => Promise<unknown>;

const FUNCTIONS: Record<string, Fn> = {
  // auth / ผู้ใช้
  login: users.login, logout: users.logout, cookieSession: users.cookieSession, checkSession: users.checkSession, getPublicToken: users.getPublicToken,
  changePassword: users.changePassword, getUsers: users.getUsers, addUser: users.addUser, updateUser: users.updateUser,
  deleteUser: users.deleteUser,
  // ทะเบียน
  getSchools: users.getSchools, checkUnit: users.checkUnit, saveUnit: users.saveUnit, addSchool: users.addSchool, updateSchool: users.updateSchool, deleteSchool: users.deleteSchool,
  getProvinces: users.getProvinces, addAffiliation: users.addAffiliation, addProvince: users.addProvince, updateProvince: users.updateProvince,
  deleteProvince: users.deleteProvince, getDistricts: users.getDistricts, addDistrict: users.addDistrict,
  updateDistrict: users.updateDistrict, deleteDistrict: users.deleteDistrict, getAffiliations: users.getAffiliations,
  getSettings: users.getSettings, saveSetting: users.saveSetting,
  getPermissions: users.getPermissions, savePermissions: users.savePermissions,
  // รายงาน
  getReports: reports.getReports, getReport: reports.getReport, createReport: reports.createReport,
  updateReport: reports.updateReport, deleteReport: reports.deleteReport, deleteReports: reports.deleteReports,
  approveReport: reports.approveReport, uploadImages: reports.uploadImages, deleteImage: reports.deleteImage,
  getDamages: reports.getDamages, saveDamages: reports.saveDamages, getDamagesSummary: reports.getDamagesSummary,
  // แดชบอร์ด / สถานะ / แจ้งเตือน / ส่งออก
  getStats: dash.getStats, getMapData: dash.getMapData, getChartData: dash.getChartData,
  getAffiliationSummary: dash.getAffiliationSummary, getSchoolStatusBoard: dash.getSchoolStatusBoard,
  getNotifications: dash.getNotifications, markNotificationRead: dash.markNotificationRead,
  markAllNotificationsRead: dash.markAllNotificationsRead, exportCSV: dash.exportCSV,
  exportCopyToSheet: dash.exportCopyToSheet, exportPrintData: dash.exportPrintData,
};

const rpc = new Hono<AppEnv>();

rpc.post('/:fn', async (c) => {
  const name = c.req.param('fn');
  const fn = Object.prototype.hasOwnProperty.call(FUNCTIONS, name) ? FUNCTIONS[name] : null;
  if (!fn) return c.json({ ok: false, error: 'ไม่พบฟังก์ชัน ' + name.slice(0, 50) }, 404);
  let args: unknown[] = [];
  try {
    const body = await c.req.json<{ args?: unknown[] }>();
    args = Array.isArray(body.args) ? body.args.slice(0, 8) : [];
  } catch {
    return c.json({ ok: false, error: 'รูปแบบคำขอไม่ถูกต้อง' }, 400);
  }
  const ctx: Ctx = {
    env: c.env,
    db: c.env.DB,
    fn: name,
    origin: new URL(c.req.url).origin,
    ip: clientIp(c.req.raw),
    waitUntil: (p) => c.executionCtx.waitUntil(p),
    cookieToken: getCookie(c, COOKIE) || undefined,
    setCookie: (t) => setSessionCookie(c, t),
  };
  try {
    const result = await fn(ctx, ...args);
    const okRes = !(result && typeof result === 'object' && (result as any).success === false);
    ctx.waitUntil(logUsage(ctx.db, { actor: ctx.actor, action: name, detail: summarizeArgs(name, args), ok: okRes, ip: ctx.ip, ua: c.req.header('user-agent') || '' }));
    return c.json({ ok: true, result: result === undefined ? null : result });
  } catch (e) {
    ctx.waitUntil(logUsage(ctx.db, { actor: ctx.actor, action: name, detail: summarizeArgs(name, args), ok: false, ip: ctx.ip, ua: c.req.header('user-agent') || '' }));
    if (e instanceof RpcError) return c.json({ ok: false, error: e.message });
    // ข้อความที่ตั้งใจแสดงให้ผู้ใช้ (ภาษาไทย) ส่งต่อได้ ที่เหลือซ่อนรายละเอียด
    const msg = (e as Error)?.message || '';
    if (/[฀-๿]/.test(msg) && !(e instanceof TypeError)) return c.json({ ok: false, error: msg });
    console.error('rpc_error', name, e);
    return c.json({ ok: false, error: 'เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่' });
  }
});

/** รูปประกอบรายงาน (id สุ่ม เดาไม่ได้ — เทียบเท่าลิงก์แชร์ของ Drive เดิม) */
export const imageRoute = new Hono<AppEnv>();
imageRoute.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^[0-9a-f-]{36}$/.test(id)) return c.json({ error: 'not_found' }, 404);
  const obj = await c.env.IMAGES.get('img/' + id);
  if (!obj) return c.json({ error: 'not_found' }, 404);
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set('Cache-Control', 'public, max-age=31536000, immutable');
  h.set('ETag', obj.httpEtag);
  h.set('Content-Security-Policy', "default-src 'none'; sandbox");
  h.set('X-Content-Type-Options', 'nosniff');
  return new Response(obj.body, { headers: h });
});

export default rpc;
