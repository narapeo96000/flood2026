-- ระยะที่ 3: LINE Login + ลงทะเบียนรออนุมัติ
ALTER TABLE users ADD COLUMN request_note TEXT;   -- รายละเอียดที่ผู้ลงทะเบียนกรอก (สถานศึกษา รหัส เหตุผล)
ALTER TABLE users ADD COLUMN line_name TEXT;      -- ชื่อที่แสดงใน LINE (ตอนลงทะเบียน)
UPDATE settings SET value = '4' WHERE key = 'schema_version';
