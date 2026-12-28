-- ปรับความทนทานก่อนใช้งานจริง: คิว Push, การแจ้ง SOS ต่อเมื่อไม่มีผู้รับเรื่อง, กันรายงานซ้ำ, ลบข้อมูลส่วนบุคคลตามกำหนด

-- คิว Push: ผู้ประมวลผลจองงานไว้ชั่วคราว (epoch ms) กันส่งซ้ำเมื่อรันพร้อมกัน
ALTER TABLE push_jobs ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0;

-- SOS: เวลาที่ผู้ขอกดจริง (คำขอที่ค้างในเครื่องอาจมาถึงช้า) และจำนวนครั้งที่แจ้งต่อ
ALTER TABLE sos_requests ADD COLUMN requested_at TEXT;
ALTER TABLE sos_requests ADD COLUMN escalations INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sos_requests ADD COLUMN anonymized_at TEXT;

-- รายงาน: รหัสที่เครื่องสร้าง ใช้กันรายงานซ้ำเมื่อกดบันทึกใหม่
ALTER TABLE reports ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX idx_reports_client ON reports(client_id) WHERE client_id IS NOT NULL;

-- ค่า sos=false เดิมไม่ได้มาจากผู้ใช้เลือก แต่หน้าแอปประชาชนเขียนทับให้ → กลับไปใช้ค่าเริ่มต้นตามบทบาท
UPDATE push_subscriptions SET prefs = json_remove(prefs, '$.sos') WHERE json_extract(prefs, '$.sos') = 0;

UPDATE settings SET value = '12' WHERE key = 'schema_version';
