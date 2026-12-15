-- คิวส่ง Web Push: ส่งทีละชุด (PUSH_BATCH) เพื่อไม่เกินขีดจำกัด subrequest ต่อครั้งของ Worker
CREATE TABLE push_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                    -- alert / sos
  payload TEXT NOT NULL,                 -- JSON ที่ส่งให้ service worker
  districts TEXT,                        -- JSON array (เฉพาะ alert) ว่าง = ทั้งจังหวัด
  cursor TEXT NOT NULL DEFAULT '',       -- id ของ subscription ล่าสุดที่ประมวลผลแล้ว
  status TEXT NOT NULL DEFAULT 'pending',-- pending / done
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  finished_at TEXT
);
CREATE INDEX idx_push_jobs_status ON push_jobs(status, created_at);

INSERT OR IGNORE INTO settings (key, value) VALUES ('auto_alerts', 'on');
UPDATE settings SET value = '2' WHERE key = 'schema_version';

-- แคชข้อมูลภายนอก / ช่วงพักการแจ้งเตือน
CREATE TABLE cache (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at TEXT,
  updated_at TEXT NOT NULL
);
