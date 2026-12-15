-- ต่อยอดระยะที่ 3: ย้ายรูปจาก Drive (กันนำเข้าซ้ำ) + ทะเบียนสถานศึกษา
ALTER TABLE report_images ADD COLUMN legacy_file_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_report_images_legacy ON report_images(legacy_file_id) WHERE legacy_file_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_schools_code ON schools(school_code);
UPDATE settings SET value = '5' WHERE key = 'schema_version';
