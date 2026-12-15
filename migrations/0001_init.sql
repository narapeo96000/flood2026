-- NARAPEO FLOOD CARE — โครงสร้างฐานข้อมูลเริ่มต้น
-- ยึดคอลัมน์จาก SHEET_CONFIG ของระบบ GAS เดิม (SCHEMA_VERSION_ 8) + ตารางใหม่ระยะที่ 1

CREATE TABLE provinces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  region TEXT
);

CREATE TABLE districts (
  id TEXT PRIMARY KEY,
  province_id TEXT NOT NULL REFERENCES provinces(id),
  name TEXT NOT NULL,
  UNIQUE (province_id, name)
);

CREATE TABLE affiliations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  short_name TEXT,
  province TEXT,
  sort_order INTEGER DEFAULT 0
);

CREATE TABLE schools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  school_code TEXT,
  place_type TEXT NOT NULL DEFAULT 'โรงเรียน',   -- โรงเรียน / วัด / มัสยิด / ศพด.
  affiliation_id TEXT REFERENCES affiliations(id),
  province TEXT,
  district TEXT,
  address TEXT,
  lat REAL,
  lng REAL,
  contact TEXT,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX idx_schools_code ON schools(school_code) WHERE school_code IS NOT NULL AND school_code <> '';
CREATE INDEX idx_schools_area ON schools(province, district);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE,
  password_hash TEXT,                  -- รองรับรูปแบบ v2$salt$hash จาก GAS และ pbkdf2$... ใหม่
  fullname TEXT,
  role TEXT NOT NULL DEFAULT 'reporter', -- admin / affiliation / province / district / school / reporter
  province TEXT,
  district TEXT,
  school_id TEXT REFERENCES schools(id),
  affiliation_id TEXT REFERENCES affiliations(id),
  email TEXT,
  phone TEXT,
  line_user_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'active', -- pending / active / suspended
  session_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  school_id TEXT REFERENCES schools(id),
  school_name TEXT,
  school_code TEXT,
  place_type TEXT,
  affiliation TEXT,
  province TEXT,
  district TEXT,
  subdistrict TEXT,
  village TEXT,
  moo TEXT,
  lat REAL,
  lng REAL,
  reporter_id TEXT,
  reporter_name TEXT,
  reporter_phone TEXT,
  report_date TEXT,
  flood_start TEXT,
  flood_end TEXT,
  water_level_cm REAL,
  flood_area_rai REAL,
  affected_rooms INTEGER,
  affected_students INTEGER,
  affected_staff INTEGER,
  flood_cause TEXT,
  teaching_status TEXT,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'pending', -- pending / approved / rejected
  approved_by TEXT,
  approved_at TEXT,
  legacy_image_folder_id TEXT,           -- โฟลเดอร์ Drive เดิมจาก GAS
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);
CREATE INDEX idx_reports_area ON reports(province, district, report_date);
CREATE INDEX idx_reports_school ON reports(school_id, report_date);
CREATE INDEX idx_reports_status ON reports(status);

CREATE TABLE report_images (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  r2_key TEXT NOT NULL,
  content_type TEXT,
  size INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_report_images_report ON report_images(report_id);

CREATE TABLE damages (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  damage_type TEXT,
  item_name TEXT,
  quantity REAL,
  unit TEXT,
  unit_price REAL,
  total_price REAL,
  note TEXT,
  updated_by TEXT,
  updated_at TEXT
);
CREATE INDEX idx_damages_report ON damages(report_id);

CREATE TABLE school_status (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  school_id TEXT REFERENCES schools(id),
  school_name TEXT,
  province TEXT,
  district TEXT,
  affiliation TEXT,
  status TEXT,
  note TEXT,
  reporter_name TEXT,
  reporter_phone TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);
CREATE INDEX idx_school_status_date ON school_status(date, school_id);

CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  type TEXT,
  message TEXT,
  target_role TEXT,
  target_province TEXT,
  target_user TEXT,
  related_id TEXT,
  read_by TEXT,                          -- JSON array ของ user id
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ===== ตารางใหม่ (ระยะที่ 1) =====

CREATE TABLE sos_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT,                        -- รหัสที่เครื่องสร้าง ใช้กันส่งซ้ำตอนส่งจากคิวออฟไลน์
  lat REAL,
  lng REAL,
  accuracy_m REAL,
  phone TEXT,
  name TEXT,
  people_count INTEGER,
  needs TEXT,                            -- JSON array เช่น ["อพยพ","อาหาร","ผู้ป่วย"]
  note TEXT,
  district TEXT,
  status TEXT NOT NULL DEFAULT 'new',    -- new / acknowledged / resolved / invalid
  handled_by TEXT,
  handled_at TEXT,
  user_id TEXT,
  ip_hash TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX idx_sos_client ON sos_requests(client_id) WHERE client_id IS NOT NULL;
CREATE INDEX idx_sos_status ON sos_requests(status, created_at);

CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_id TEXT,
  prefs TEXT NOT NULL DEFAULT '{"alerts":true,"sos":false,"reports":false,"districts":[]}',
  user_agent TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);

CREATE TABLE hotlines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  district TEXT,                         -- ว่าง = ใช้ทั้งจังหวัด/ทั่วประเทศ
  category TEXT,
  sort_order INTEGER DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE alerts (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL,                   -- info / watch / warning / severe
  title TEXT NOT NULL,
  message TEXT,
  districts TEXT,                        -- JSON array, ว่าง = ทั้งจังหวัด
  source TEXT,                           -- admin / tmd / auto
  created_by TEXT,
  expires_at TEXT,
  pushed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_alerts_created ON alerts(created_at);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- ===== ข้อมูลตั้งต้น =====

INSERT INTO provinces (id, name, region) VALUES ('P96', 'นราธิวาส', 'ใต้');

INSERT INTO districts (id, province_id, name) VALUES
  ('D9601','P96','เมืองนราธิวาส'), ('D9602','P96','ตากใบ'),      ('D9603','P96','บาเจาะ'),
  ('D9604','P96','ยี่งอ'),          ('D9605','P96','ระแงะ'),       ('D9606','P96','รือเสาะ'),
  ('D9607','P96','ศรีสาคร'),        ('D9608','P96','แว้ง'),        ('D9609','P96','สุคิริน'),
  ('D9610','P96','สุไหงโก-ลก'),      ('D9611','P96','สุไหงปาดี'),    ('D9612','P96','จะแนะ'),
  ('D9613','P96','เจาะไอร้อง');

INSERT INTO affiliations (id, name, short_name, province, sort_order) VALUES
  ('AFF-SPP1', 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษานราธิวาส เขต 1', 'สพป.นราธิวาส เขต 1', 'นราธิวาส', 1),
  ('AFF-SPP2', 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษานราธิวาส เขต 2', 'สพป.นราธิวาส เขต 2', 'นราธิวาส', 2),
  ('AFF-SPP3', 'สำนักงานเขตพื้นที่การศึกษาประถมศึกษานราธิวาส เขต 3', 'สพป.นราธิวาส เขต 3', 'นราธิวาส', 3),
  ('AFF-SPM',  'สำนักงานเขตพื้นที่การศึกษามัธยมศึกษานราธิวาส', 'สพม.นราธิวาส', 'นราธิวาส', 4),
  ('AFF-SCH',  'สำนักงานส่งเสริมการศึกษาเอกชนจังหวัดนราธิวาส', 'สช.นราธิวาส', 'นราธิวาส', 5),
  ('AFF-LAO',  'องค์กรปกครองส่วนท้องถิ่น', 'อปท.', 'นราธิวาส', 6),
  ('AFF-OTH',  'อื่น ๆ', 'อื่น ๆ', 'นราธิวาส', 99);

-- สายด่วนระดับประเทศ (สายด่วนระดับจังหวัด/อำเภอ ให้แอดมินเพิ่มภายหลัง)
INSERT INTO hotlines (id, name, phone, district, category, sort_order) VALUES
  ('H-1784', 'กรมป้องกันและบรรเทาสาธารณภัย (ปภ.)', '1784', NULL, 'ภัยพิบัติ', 1),
  ('H-1669', 'เจ็บป่วยฉุกเฉิน (สพฉ.)', '1669', NULL, 'การแพทย์', 2),
  ('H-191',  'ตำรวจ / เหตุด่วนเหตุร้าย', '191', NULL, 'ความปลอดภัย', 3),
  ('H-199',  'ดับเพลิงและกู้ภัย', '199', NULL, 'กู้ภัย', 4),
  ('H-1182', 'กรมอุตุนิยมวิทยา', '1182', NULL, 'ข้อมูลอากาศ', 5),
  ('H-1460', 'กรมชลประทาน', '1460', NULL, 'ข้อมูลน้ำ', 6),
  ('H-1567', 'ศูนย์ดำรงธรรม', '1567', NULL, 'ร้องเรียน/ช่วยเหลือ', 7);

INSERT INTO settings (key, value) VALUES ('schema_version', '1');
