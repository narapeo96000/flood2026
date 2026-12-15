-- ระยะที่ 2: ย้ายระบบรายงานจาก GAS
-- session แบบ token (ใช้ร่วมกันทั้งหน้าเจ้าหน้าที่และระบบรายงาน) + ตัวนับจำกัดอัตรา (แทน KV ที่เขียนได้จำกัดต่อวัน)

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT,                          -- NULL = ผู้ใช้ทั่วไป (ไม่ล็อกอิน)
  pid TEXT,                              -- รหัสผู้ใช้ทั่วไปแต่ละคน (เจ้าของรายงานที่ส่ง)
  ver INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,           -- ms: อายุสูงสุด
  idle_sec INTEGER NOT NULL,             -- ไม่ใช้งานเกินนี้ = หมดอายุ
  last_seen INTEGER NOT NULL,            -- ms
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_exp ON sessions(expires_at);

CREATE TABLE counters (
  key TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  expires_at INTEGER NOT NULL            -- ms
);

-- สังกัด: ใช้รหัสเดียวกับตัวเลือกในฟอร์มรายงานของระบบเดิม (AFF_ORDER)
DELETE FROM affiliations;
INSERT INTO affiliations (id, name, short_name, province, sort_order) VALUES
  ('สพป.นธ 1', 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษานราธิวาส เขต 1', 'สพป.นธ 1', 'นราธิวาส', 1),
  ('สพป.นธ 2', 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษานราธิวาส เขต 2', 'สพป.นธ 2', 'นราธิวาส', 2),
  ('สพป.นธ 3', 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษานราธิวาส เขต 3', 'สพป.นธ 3', 'นราธิวาส', 3),
  ('สพม.นธ', 'สำนักงานเขตพื้นที่การศึกษามัธยมศึกษานราธิวาส', 'สพม.นธ', 'นราธิวาส', 4),
  ('สศศ.', 'สำนักบริหารงานการศึกษาพิเศษ', 'สศศ.', 'นราธิวาส', 5),
  ('สอศ.', 'สำนักงานคณะกรรมการการอาชีวศึกษา', 'สอศ.', 'นราธิวาส', 6),
  ('สกร.', 'สำนักงานส่งเสริมการเรียนรู้', 'สกร.', 'นราธิวาส', 7),
  ('สช. (ในระบบ)', 'สำนักงานส่งเสริมการศึกษาเอกชน (ในระบบ)', 'สช. (ในระบบ)', 'นราธิวาส', 8),
  ('สช. (นอกระบบ)', 'สำนักงานส่งเสริมการศึกษาเอกชน (นอกระบบ)', 'สช. (นอกระบบ)', 'นราธิวาส', 9),
  ('อปท./เทศบาล', 'องค์กรปกครองส่วนท้องถิ่น / เทศบาล', 'อปท./เทศบาล', 'นราธิวาส', 10),
  ('อบจ.', 'องค์การบริหารส่วนจังหวัด', 'อบจ.', 'นราธิวาส', 11),
  ('ศพด.', 'ศูนย์พัฒนาเด็กเล็ก', 'ศพด.', 'นราธิวาส', 12),
  ('อว.', 'กระทรวงการอุดมศึกษาฯ', 'อว.', 'นราธิวาส', 13),
  ('ตร.', 'สำนักงานตำรวจแห่งชาติ (ตชด.)', 'ตร.', 'นราธิวาส', 14),
  ('อื่นๆ', 'อื่น ๆ', 'อื่นๆ', 'นราธิวาส', 99);

ALTER TABLE report_images ADD COLUMN name TEXT;
CREATE INDEX idx_notifications_created ON notifications(created_at);

UPDATE settings SET value = '3' WHERE key = 'schema_version';
