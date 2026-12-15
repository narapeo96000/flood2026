# flood2026 — NARAPEO FLOOD CARE
ระบบรายงานสถานการณ์อุทกภัยและดินถล่ม สำนักงานศึกษาธิการจังหวัดนราธิวาส

ทำงานบน Cloudflare Workers + D1 + R2 + KV
หน้าเว็บ: https://flood2026.narapeo96000.workers.dev

## โครงสร้าง
- `src/` — Worker (Hono) / API
- `public/` — หน้าเว็บ (static assets)
- `migrations/` — โครงสร้างฐานข้อมูล D1
- `legacy/gas/` — ระบบเดิมบน Google Apps Script (ใช้อ้างอิงตอนย้ายระบบ)
- `docs/` — บันทึกแต่ละระยะ

## คำสั่ง
```
npm install
npm run typecheck
npm run db:migrate:remote
npm run deploy
```
ค่าลับ (VAPID, SESSION_SECRET) อยู่ใน `.dev.vars` / `.secrets/` ในเครื่องเท่านั้น ห้าม commit
