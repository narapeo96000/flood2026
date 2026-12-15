-- ศูนย์พักพิงชั่วคราว (หน้า "ช่วยเหลือ") — ผู้ดูแลจัดการจาก /admin
CREATE TABLE IF NOT EXISTS shelters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  district TEXT,
  subdistrict TEXT,
  address TEXT,
  lat REAL,
  lng REAL,
  capacity INTEGER,              -- รองรับได้ (คน)
  occupancy INTEGER,             -- ผู้พักพิงขณะนี้ (คน)
  phone TEXT,                    -- เบอร์ของหน่วยงาน/ศูนย์ (ไม่ใช่เบอร์ส่วนตัว)
  facilities TEXT,               -- สิ่งอำนวยความสะดวก เช่น อาหาร น้ำดื่ม ห้องน้ำ หน่วยแพทย์
  status TEXT NOT NULL DEFAULT 'standby',   -- open | full | standby | closed
  note TEXT,
  sort_order INTEGER NOT NULL DEFAULT 50,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_shelters_district ON shelters(district);
