# ระยะที่ 3: ล็อกอินชุดเดียว, LINE Login, ลงทะเบียนรออนุมัติ, ซิงก์ Google Sheets

สถานะ: ติดตั้งบนระบบจริงแล้ว (15 ธ.ค. 2569) — LINE Login ใช้ Channel 2013201052 (Provider น้องศึกษา)

## สาระสำคัญ

- **ล็อกอินชุดเดียว**: หน้าเจ้าหน้าที่ (/admin.html) กับหน้าระบบรายงาน (/report) ใช้ session เดียวกันในตาราง `sessions` ของ D1 ล็อกอินหน้าใดก็ใช้ได้ทั้งสองหน้า (เลิกใช้ KV สำหรับ session → ไม่ติดโควตาเขียน KV)
- **LINE Login**: ปุ่ม "เข้าสู่ระบบด้วย LINE" ในหน้า /report และหน้า /register.html ผู้ใช้ที่ล็อกอินอยู่กด "เชื่อมบัญชี LINE" เพื่อผูกบัญชีเดิมได้
- **ลงทะเบียนรออนุมัติ**: คนที่ยังไม่มีบัญชีเข้าด้วย LINE → กรอกชื่อ เบอร์ ตำแหน่ง บทบาทที่ขอ สังกัด อำเภอ สถานศึกษา → สถานะ "รออนุมัติ" และ admin ได้รับการแจ้งเตือน
- **อนุมัติ**: admin ทำได้ 2 ที่ — /admin.html แท็บ "คำขอลงทะเบียน" (กำหนดบทบาท สังกัด อำเภอ → อนุมัติ/ไม่อนุมัติ) หรือ /report → จัดการผู้ใช้ (แก้ได้ทุกช่อง รวมถึงผูกสถานศึกษา)
- การเพิ่ม/แก้/ลบผู้ใช้และการอนุมัติบันทึกใน audit_log
- **ซิงก์ Google Sheets**: ข้อมูลไหลทางเดียวจากระบบใหม่ → Sheet ทุก 15 นาที ผ่านสคริปต์ `legacy/gas/SyncToSheet.gs` (ไม่ต้องใช้ Service Account)

## บทบาท

| บทบาท | เห็นรายงาน | สร้าง/แก้รายงาน |
|---|---|---|
| admin | ทั้งหมด + จัดการผู้ใช้/ทะเบียน/อนุมัติ | ได้ทั้งหมด |
| province | ทั้งจังหวัด | ดูอย่างเดียว |
| affiliation | ทุกหน่วยงานในสังกัดตนเอง | ดูอย่างเดียว |
| district | ในอำเภอตนเอง | ดูอย่างเดียว |
| school | ของสถานศึกษาตนเอง (ต้องผูก school_id) | ได้ |
| reporter / ผู้ใช้ทั่วไป | ของตนเอง | ได้ (แก้ไม่ได้หลังอนุมัติ) |

## สิ่งที่ผู้ดูแลระบบต้องทำ

### 1) เปิดใช้ LINE Login

1. https://developers.line.biz → สร้าง Provider (เช่น ศธจ.นราธิวาส) → สร้าง Channel ชนิด **LINE Login**
2. แท็บ LINE Login → Callback URL: `https://flood2026.narapeo96000.workers.dev/api/auth/line/callback`
   (ถ้าใช้โดเมน naraflood.com ให้เพิ่ม `https://naraflood.com/api/auth/line/callback` ด้วย)
3. เปิด Channel เป็น **Published** (ไม่เช่นนั้นเข้าได้เฉพาะผู้ดูแล Channel)
4. ใส่ Channel ID ใน `wrangler.jsonc` → `"LINE_CHANNEL_ID": "..."` แล้วตั้ง Channel secret:
   ```
   npx wrangler secret put LINE_CHANNEL_SECRET
   npx wrangler deploy
   ```

### 2) ซิงก์ลง Google Sheet

1. เปิด Sheet ที่ต้องการ → ส่วนขยาย → Apps Script → วางโค้ด `legacy/gas/SyncToSheet.gs`
2. ตั้งค่าโปรเจกต์ → Script properties:
   - `FLOODCARE_URL` = `https://flood2026.narapeo96000.workers.dev`
   - `FLOODCARE_KEY` = ค่าในไฟล์ `.secrets/sheets-sync-key.txt` (อย่าแชร์)
3. Run ฟังก์ชัน `installSyncTrigger` หนึ่งครั้ง → แท็บ "รายงาน (FLOOD CARE)" จะอัปเดตทุก 15 นาที

ข้อมูลที่ซิงก์: คอลัมน์เดียวกับการส่งออก CSV (มีชื่อผู้รายงาน ไม่มีเบอร์โทร) + รหัสรายงานและเวลาบันทึก
ผู้ที่เปิด Sheet ได้จะเห็นข้อมูลทุกรายงาน — แชร์ Sheet เฉพาะผู้ที่ควรเห็นทั้งจังหวัด

## ความปลอดภัย

- LINE: ใช้ OpenID Connect (state + nonce) และให้ LINE ตรวจ id_token ที่ `/oauth2/v2.1/verify`
- ข้อมูลระหว่างลงทะเบียนเก็บใน cookie ที่ลงลายมือชื่อ HMAC (SESSION_SECRET) อายุ 30 นาที
- ลงทะเบียนได้ไม่เกิน 10 ครั้ง/ชม./IP, ไม่เก็บ LINE user id ในผลลัพธ์ที่ส่งให้หน้าเว็บ
- endpoint ซิงก์ `/api/sync/reports` ต้องมี `Authorization: Bearer <SHEETS_SYNC_KEY>` (สุ่ม 256 บิต)
- cookie session เปลี่ยนเป็น SameSite=Lax (จำเป็นเมื่อกลับจาก LINE) การป้องกัน CSRF ยังใช้การตรวจ Origin + JSON เหมือนเดิม

## ผลการทดสอบ

- ทดสอบถดถอย (regression) ระบบรายงานด้วยผู้ใช้ทั่วไปทั้งชุด — ผ่าน
- `/api/sync/reports`: ไม่มีกุญแจ/กุญแจผิด → 401, กุญแจถูก → 15 แถว 28 คอลัมน์ ความเสียหายรวม 42,000 บาท ตรงกับระบบ — ผ่าน
- `cookieSession` ด้วย cookie ปลอม → ไม่ผ่าน — ผ่าน
- LINE: เมื่อยังไม่ตั้งค่า ปุ่มพาไปหน้าแจ้ง "ยังไม่ได้เปิดใช้" และ endpoint ลงทะเบียนปฏิเสธ — ผ่าน
- LINE จริง: ลงทะเบียนด้วยบัญชี LINE → บันทึกผู้ใช้สถานะรออนุมัติ + แจ้งเตือน admin + audit — ผ่าน
- admin อนุมัติ → สถานะ active บทบาทสังกัด — ผ่าน
- ผู้ได้รับอนุมัติเข้าสู่ระบบด้วย LINE (หน้า /admin.html) → session บทบาทสังกัด + audit login_line — ผ่าน (15 ธ.ค. 2569)
- หน้า /admin.html มีปุ่มเข้าสู่ระบบด้วย LINE และแท็บ "คำขอลงทะเบียน"; หลังล็อกอินกลับไปหน้าที่กดมา

## งานต่อยอด (15 ธ.ค. 2569)

### ทะเบียนสถานศึกษา
- /admin.html แท็บ **"สถานศึกษา"** (admin): นำเข้าไฟล์ CSV และปุ่ม "สร้างจากรายงาน"
- หัวคอลัมน์ที่รองรับ: รหัสสถานศึกษา, ชื่อสถานศึกษา (จำเป็น), อำเภอ, สังกัด (ชื่อย่อ เช่น สพป.นธ 1), ประเภท (โรงเรียน/วัด/มัสยิด/ศพด.), ละติจูด, ลองจิจูด, ที่อยู่
- รหัสซ้ำ = ปรับปรุงข้อมูลเดิม; หลังนำเข้า ระบบผูกรายงานกับทะเบียนด้วยรหัสอัตโนมัติ; ผู้ลงทะเบียนที่กรอกรหัสตรงกับทะเบียนจะผูกสถานศึกษาทันที
- ไม่พบทะเบียนสถานศึกษา จ.นราธิวาส ใน Drive — ต้องได้ไฟล์จาก สพป./สพม./สช. แล้วนำเข้า

### ย้ายรูปเดิมจาก Google Drive
- `legacy/gas/MigrateImages.gs` วางในโปรเจกต์ Apps Script เดียวกับ SyncToSheet (ใช้ Script properties ชุดเดียวกัน) แล้ว Run `migrateImages`
- ต้องรันด้วยบัญชีที่เปิดโฟลเดอร์รูปของระบบเดิมได้; รันซ้ำได้ (ไฟล์ที่ย้ายแล้วถูกข้าม, รอบละไม่เกิน 5 นาที)
- endpoint: `GET /api/sync/image-folders`, `POST /api/sync/images` (Bearer SHEETS_SYNC_KEY, ตรวจ magic bytes, ไม่เกิน 15MB/ไฟล์)
- ปัจจุบันมี 4 รายงานที่มีโฟลเดอร์รูปเดิม

### สำรองรูปลง Google Drive (R2 เป็นที่เก็บหลัก)
- `legacy/gas/BackupImages.gs` วางในโปรเจกต์เดียวกับ SyncToSheet แล้ว Run `installSyncTrigger` อีกครั้ง → ทุก 15 นาที ซิงก์ Sheet แล้วสำรองรูปใหม่
- โฟลเดอร์ `FLOOD CARE - รูปสำรอง/<วันที่รายงาน> <สถานศึกษา> (<รหัส 8 ตัว>)/` ใน Drive ของบัญชีที่รันสคริปต์ (ไม่เปิดแชร์)
- จำตำแหน่งล่าสุด (BACKUP_SINCE/BACKUP_AFTER) จึงไม่สำรองซ้ำ; รูปที่ย้ายมาจาก Drive เดิมไม่สำรองซ้ำ; รูปที่ลบในระบบยังอยู่ใน Drive
- ถ้า Google ขัดข้อง ระบบรายงานยังรับรูปได้ตามปกติ (สำรองตามทีหลัง)
- endpoint: `GET /api/sync/images-since?since=&after=` (Bearer SHEETS_SYNC_KEY)

### แจ้งผลอนุมัติทาง LINE
- ต้องมี LINE Official Account (Messaging API channel) ใน **Provider เดียวกัน** (น้องศึกษา) กับ LINE Login channel
- ตั้ง `npx wrangler secret put LINE_MESSAGING_TOKEN` (Channel access token แบบ long-lived)
- ใน LINE Login channel → Basic settings → **Linked LINE Official Account** เลือก OA นั้น ระบบจะชวนผู้ใช้เพิ่มเพื่อนตอนล็อกอิน (bot_prompt=aggressive)
- อนุมัติ/ไม่อนุมัติ (ทั้งใน /admin.html และ /report) → ส่งข้อความแจ้งผู้ขอ; ถ้ายังไม่ตั้งค่าหรือผู้ใช้ไม่ได้เพิ่มเพื่อน ระบบข้ามโดยไม่กระทบการอนุมัติ

## งานค้าง

1. ~~เปลี่ยน Channel secret และเปลี่ยน Channel เป็น Published~~ — ทำแล้ว (15 ธ.ค. 2569)
2. ตั้ง LINE OA + LINE_MESSAGING_TOKEN เพื่อเปิดการแจ้งผลอนุมัติ
3. หาไฟล์ทะเบียนสถานศึกษาแล้วนำเข้า
4. รัน MigrateImages.gs
5. ผู้ใช้ทุกคนต้องล็อกอินใหม่หนึ่งครั้ง เพราะ session เดิมใน KV เลิกใช้แล้ว
