-- หน่วยงานที่เพิ่มโดยผู้ใช้ (ใช้ตรวจสิทธิ์แก้ไข) และรหัสอัตโนมัติให้หน่วยงานที่ยังไม่มีรหัส
ALTER TABLE schools ADD COLUMN created_by TEXT;
UPDATE settings SET value = '9' WHERE key = 'schema_version';

-- ใส่รหัสอัตโนมัติ (SCH-00001, CDC-00001, ...) ให้หน่วยงานที่ยังไม่มีรหัส เรียงตามประเภท ชื่อ อำเภอ
UPDATE schools SET school_code = (
  SELECT t.p || '-' || printf('%05d', t.rn) FROM (
    SELECT id,
      CASE place_type WHEN 'โรงเรียน' THEN 'SCH' WHEN 'ศพด.' THEN 'CDC' WHEN 'ปอเนาะ' THEN 'PON' WHEN 'ตาดีกา' THEN 'TDK' WHEN 'วัด' THEN 'WAT' WHEN 'มัสยิด' THEN 'MSY' ELSE 'UNT' END AS p,
      ROW_NUMBER() OVER (PARTITION BY place_type ORDER BY name, district, id) AS rn
    FROM schools WHERE school_code IS NULL OR school_code = ''
  ) t WHERE t.id = schools.id
) WHERE school_code IS NULL OR school_code = '';

-- บันทึกการใช้งานของผู้ใช้ (ผู้ใช้ที่ล็อกอิน + LINE ID ถ้าเข้าด้วย LINE)
CREATE TABLE IF NOT EXISTS usage_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  user_id TEXT,
  username TEXT,
  role TEXT,
  line_user_id TEXT,
  auth_via TEXT,          -- password / line / public
  action TEXT NOT NULL,
  detail TEXT,
  ok INTEGER NOT NULL DEFAULT 1,
  ip TEXT,
  ua TEXT
);
CREATE INDEX IF NOT EXISTS idx_usage_at ON usage_log(at);
CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_log(user_id, at);
CREATE INDEX IF NOT EXISTS idx_usage_line ON usage_log(line_user_id, at);
