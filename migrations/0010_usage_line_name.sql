-- ชื่อที่แสดงใน LINE ของผู้ใช้ (ใช้ระบุตัวตนควบคู่กับ LINE ID ใน usage_log)
ALTER TABLE usage_log ADD COLUMN line_name TEXT;
UPDATE settings SET value = '10' WHERE key = 'schema_version';
