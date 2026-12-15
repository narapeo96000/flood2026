-- ทะเบียนสถานศึกษาจาก GD-Catalog จ.นราธิวาส (จำนวนนักเรียนรายสถานศึกษา)
ALTER TABLE schools ADD COLUMN students INTEGER;   -- จำนวนนักเรียน
ALTER TABLE schools ADD COLUMN data_year TEXT;     -- ปีข้อมูล (พ.ศ.)
ALTER TABLE schools ADD COLUMN source TEXT;        -- gdcatalog / csv / reports / manual
UPDATE settings SET value = '6' WHERE key = 'schema_version';
