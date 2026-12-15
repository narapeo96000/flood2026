# นำเข้าข้อมูลจาก Google Sheet ของระบบเดิม → SQL สำหรับ D1
# อินพุต: ไฟล์ markdown ที่มีตารางแต่ละชีต (หัวข้อ "# ชื่อชีต" ตามด้วยตาราง | ... |)
# เอาต์พุต: ไฟล์ SQL (INSERT OR IGNORE → รันซ้ำได้ ไม่ทับข้อมูลที่มีอยู่)
# ไฟล์ทั้งสองมีข้อมูลส่วนบุคคล (ชื่อ/เบอร์ผู้รายงาน) เก็บไว้ใน .secrets/ เท่านั้น
#
# วิธีใช้:
#   python scripts/import-gas-sheet.py .secrets/gas-sheet.md .secrets/import-gas.sql
#   npx wrangler d1 execute flood2026 --remote --file .secrets/import-gas.sql
#
# ผู้ใช้จากชีต "ผู้ใช้" นำเข้าพร้อมแฮชรหัสผ่านเดิม (v2$...) จึงล็อกอินด้วยรหัสเดิมได้
# ยกเว้นชื่อผู้ใช้ที่มีอยู่แล้วใน D1 (เช่น admin) จะถูกข้าม
import re
import sys

src, out = sys.argv[1], sys.argv[2]
text = open(src, encoding='utf-8').read()

sheets = {}
cur = None
for line in text.splitlines():
    if line.startswith('# '):
        cur = line[2:].strip()
        sheets[cur] = []
    elif cur and line.startswith('|'):
        cells = [c.strip().replace('\\_', '_') for c in line.strip().strip('|').split('|')]
        if all(re.fullmatch(r':?-+:?', c) for c in cells if c):
            continue
        sheets[cur].append(cells)


def rows(name):
    t = sheets.get(name) or []
    if not t:
        return []
    head = t[0]
    return [dict(zip(head, r)) for r in t[1:]]


def q(v):
    if v is None or v == '':
        return 'NULL'
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("'", "''") + "'"


def number(v, integer=False):
    v = (v or '').replace(',', '').strip()
    if not v:
        return None
    try:
        n = float(v)
    except ValueError:
        return None
    return int(round(n)) if integer else n


sql = ['-- นำเข้าจาก Google Sheet ของระบบเดิม (สร้างโดย scripts/import-gas-sheet.py)']

REPORT_TEXT = ['id', 'school_name', 'province', 'district', 'reporter_id', 'reporter_name', 'report_date', 'flood_start',
               'flood_end', 'flood_cause', 'affiliation', 'description', 'status', 'approved_by', 'approved_at', 'created_at',
               'reporter_phone', 'school_code', 'teaching_status', 'place_type', 'village', 'moo', 'subdistrict']
REPORT_INT = ['affected_rooms', 'affected_students', 'affected_staff']
REPORT_REAL = ['water_level_cm', 'flood_area_rai', 'lat', 'lng']

n_rep = 0
for r in rows('รายงานน้ำท่วม'):
    if not r.get('id'):
        continue
    v = {k: r.get(k, '') for k in REPORT_TEXT}
    v['school_code'] = v['school_code'].lstrip("'")
    v['reporter_phone'] = v['reporter_phone'].lstrip("'")
    v['status'] = v['status'] or 'pending'
    for k in REPORT_INT:
        v[k] = number(r.get(k), True)
    for k in REPORT_REAL:
        v[k] = number(r.get(k))
    v['legacy_image_folder_id'] = r.get('image_folder_id', '')
    # school_id ของระบบเดิมอ้างถึงทะเบียนในชีต ซึ่งยังว่าง → ไม่นำเข้า (ป้องกัน FK ผิด)
    cols = list(v.keys())
    sql.append(f"INSERT OR IGNORE INTO reports ({', '.join(cols)}) VALUES ({', '.join(q(v[c]) for c in cols)});")
    n_rep += 1

n_dmg = 0
for d in rows('ความเสียหาย'):
    if not d.get('id'):
        continue
    qty, price = number(d.get('quantity')) or 0, number(d.get('unit_price')) or 0
    total = number(d.get('total_price'))
    v = {
        'id': d['id'], 'report_id': d['report_id'], 'damage_type': d.get('damage_type', ''), 'item_name': d.get('item_name', ''),
        'quantity': qty, 'unit': d.get('unit', ''), 'unit_price': price,
        'total_price': total if total is not None else round(qty * price, 2), 'note': d.get('note', ''),
        'updated_by': d.get('updated_by', ''), 'updated_at': d.get('updated_at', ''),
    }
    cols = list(v.keys())
    sql.append(f"INSERT OR IGNORE INTO damages ({', '.join(cols)}) SELECT {', '.join(q(v[c]) for c in cols)} "
               f"WHERE EXISTS (SELECT 1 FROM reports WHERE id = {q(v['report_id'])});")
    n_dmg += 1

n_ntf = 0
for n in rows('การแจ้งเตือน'):
    if not n.get('id'):
        continue
    cols = ['id', 'type', 'message', 'target_role', 'target_province', 'related_id', 'created_at', 'read_by', 'target_user']
    sql.append(f"INSERT OR IGNORE INTO notifications ({', '.join(cols)}) VALUES ({', '.join(q(n.get(c, '')) for c in cols)});")
    n_ntf += 1

n_usr = 0
for u in rows('ผู้ใช้'):
    if not u.get('id') or not u.get('username'):
        continue
    active = str(u.get('active', '')).lower() == 'true'
    v = {
        'id': u['id'], 'username': u['username'].lower(), 'password_hash': u.get('password_hash', ''), 'fullname': u.get('fullname', ''),
        'role': u.get('role') or 'reporter', 'province': u.get('province', ''), 'district': u.get('district', ''),
        'email': u.get('email', ''), 'status': 'active' if active else 'suspended', 'created_at': u.get('created_at', ''),
    }
    cols = list(v.keys())
    sql.append(f"INSERT OR IGNORE INTO users ({', '.join(cols)}) SELECT {', '.join(q(v[c]) for c in cols)} "
               f"WHERE NOT EXISTS (SELECT 1 FROM users WHERE lower(username) = {q(v['username'])});")
    n_usr += 1

open(out, 'w', encoding='utf-8', newline='\n').write('\n'.join(sql) + '\n')
print(f'reports={n_rep} damages={n_dmg} notifications={n_ntf} users={n_usr} → {out}')
