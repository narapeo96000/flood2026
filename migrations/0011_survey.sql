-- แบบประเมินความพึงพอใจและคุณภาพของระบบ
CREATE TABLE IF NOT EXISTS survey_responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  grp TEXT,                 -- กลุ่มผู้ใช้: ประชาชน / ครู-บุคลากร / เจ้าหน้าที่ / อื่นๆ
  q1 INTEGER, q2 INTEGER, q3 INTEGER, q4 INTEGER, q5 INTEGER,   -- ใช้งานง่าย / ข้อมูลถูกต้อง / รวดเร็ว / ออกแบบ / เป็นประโยชน์ (1-5)
  overall INTEGER NOT NULL, -- ความพึงพอใจโดยรวม (1-5)
  comment TEXT,             -- ข้อเสนอแนะ
  user_id TEXT,             -- ถ้าล็อกอินอยู่ (เฉพาะผู้ดูแลเห็น)
  line_user_id TEXT,
  ua TEXT
);
CREATE INDEX IF NOT EXISTS idx_survey_at ON survey_responses(at);
