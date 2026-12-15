# ระยะที่ 0: เตรียมโครงการ (15 ธ.ค. 2569)

## ทรัพยากรบน Cloudflare (บัญชี 94d90ae0…)

| ส่วน | ชื่อ | binding |
|---|---|---|
| Worker | `flood2026` → https://flood2026.narapeo96000.workers.dev | – |
| D1 | `flood2026` (920d275e-4966-42cc-913f-d54afa297de3, APAC) | `DB` |
| KV | `FLOOD_KV` (8f105216bc324b64ac903ec67f64aba5) | `KV` |
| R2 | `flood2026-images` | `IMAGES` |
| Secrets | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_JWK`, `SESSION_SECRET` | – |

สำเนา secrets อยู่ที่ `.secrets/secrets.json` และ `.dev.vars` ในเครื่องเท่านั้น (ไม่ขึ้น git)
ถ้าคีย์ VAPID หาย ผู้ใช้ทุกคนต้องสมัครรับแจ้งเตือนใหม่ จึงต้องสำรองไฟล์นี้ไว้ในที่ปลอดภัย

## API ที่ใช้ได้แล้ว
- `GET /api/health`: ตรวจ D1, KV, R2 และ secrets
- `GET /api/config`: ค่าตั้งต้น (จังหวัด, จุดกลางแผนที่, เกณฑ์ระดับน้ำ 30/60 ซม., VAPID public key)
- `GET /api/hotlines`: สายด่วนจาก D1

## ผลตรวจแหล่งข้อมูลภายนอก

| แหล่ง | ผล | ใช้อย่างไรในระยะที่ 1 |
|---|---|---|
| เรดาร์ฝนนราธิวาส กรมอุตุฯ `https://weather.tmd.go.th/nrt/nrt240_latest.jpg` | ✅ เปิดได้ เป็นภาพ JPEG ประมาณ 270 KB (หน้า `nrt.php`, ภาพเคลื่อนไหว `nrtloop.php`) | Worker ดึงมาแคชใน KV/R2 ทุก 10 นาที แล้วแสดงในแอป (และให้ดูได้ตอนออฟไลน์) |
| ระดับน้ำสาธารณะ ThaiWater (สสน.) `https://api-v3.thaiwater.net/api/v1/thaiwater30/public/waterlevel_load` | ✅ ไม่ต้องใช้คีย์ พบสถานีในนราธิวาส 11 แห่ง มี `situation_level` และอัปเดตทุก 30 นาที | Cron ดึงทุก 15 นาที กรองเฉพาะนราธิวาส ใช้แสดงบนแผนที่ และส่ง Push เมื่อเกินเกณฑ์ |
| naraflood.com/map, /route | ✅ ไม่ห้ามฝังใน iframe (ไม่มี X-Frame-Options) เว็บนี้ดึงข้อมูลจาก ThaiWater, HII, กรมทรัพยากรน้ำ, กรมชลประทาน และ cctv.disaster.go.th ผ่าน proxy ส่วนตัว | ฝังหน้าเว็บหรือใส่ลิงก์ ควรแจ้งหรือขออนุญาตเจ้าของเว็บก่อน ไม่ควรใช้ proxy ของเขาโดยตรง |
| API กรมอุตุฯ (data.tmd.go.th) | ⚠️ ต้องลงทะเบียนขอ token | ข้อมูลคาดการณ์ฝนรายพื้นที่และประกาศเตือนภัย จะเพิ่มเมื่อได้ token |

## ปัญหาที่พบ
- `wrangler d1 migrations apply --local` และ `wrangler dev` รันในเครื่องนี้ไม่ได้ (`spawn UNKNOWN` ตอนเรียก workerd) น่าจะถูกโปรแกรมป้องกันไวรัสหรือนโยบายเครื่องบล็อก
  ส่วนฐานข้อมูลบน Cloudflare (remote) migrate ผ่านแล้ว ทดสอบผ่าน URL จริงหรือใช้ `wrangler dev --remote` แทนได้

## ขั้นถัดไป (ระยะที่ 1)
แอปเว็บติดตั้งได้ (PWA) + Service Worker, หน้า SOS พร้อมคิวออฟไลน์, แผนที่ (จุดรายงาน, สถานีวัดน้ำ ThaiWater, เรดาร์), Web Push และหน้าแอดมินสำหรับประกาศเตือนภัย สายด่วน และ SOS
