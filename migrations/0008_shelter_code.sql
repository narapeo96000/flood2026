-- รหัสศูนย์พักพิงของ ปภ. (shelter.disaster.go.th) และแหล่งที่มา
ALTER TABLE shelters ADD COLUMN code TEXT;
ALTER TABLE shelters ADD COLUMN source TEXT;          -- ddpm = ปภ., manual = ผู้ดูแลเพิ่มเอง
CREATE UNIQUE INDEX IF NOT EXISTS idx_shelters_code ON shelters(code) WHERE code IS NOT NULL AND code <> '';
