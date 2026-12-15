# แปลงหน้า UI ของระบบเดิม (legacy/gas/Index.html) เป็น public/report.html
# - ใช้ไลบรารีจาก /vendor แทน CDN
# - callServer() เรียก /api/rpc/<ฟังก์ชัน> แทน Apps Script runner
# ใช้ครั้งเดียวตอนย้ายระบบ หลังจากนี้แก้ public/report.html โดยตรง
# วิธีใช้: python scripts/port-gas-ui.py
import sys

src = open('legacy/gas/Index.html', encoding='utf-8').read()
s = src


def rep(old, new, count=1):
    global s
    n = s.count(old)
    if n != count:
        sys.exit(f'ไม่พบข้อความที่ต้องแทน ({n} ครั้ง): {old[:70]}')
    s = s.replace(old, new)


rep('<link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css" rel="stylesheet">',
    '<link href="/vendor/fontawesome/css/all.min.css" rel="stylesheet">')
rep('<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">',
    '<link rel="stylesheet" href="/vendor/leaflet/leaflet.css">')
rep('<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>',
    '<script src="/vendor/leaflet/leaflet.js"></script>')
rep('<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js"></script>',
    '<script src="/vendor/chartjs/chart.umd.js"></script>')
rep('<script src="https://cdn.jsdelivr.net/npm/sweetalert2@11"></script>',
    '<script src="/vendor/sweetalert2/sweetalert2.all.min.js"></script>')
rep('<meta charset="UTF-8">', '''<meta charset="UTF-8">
  <!-- ระบบรายงานน้ำท่วม: ย้ายจาก Google Apps Script มาใช้ Cloudflare Worker (/api/rpc) — ต้นฉบับอยู่ที่ legacy/gas/Index.html -->
  <link rel="manifest" href="/manifest.webmanifest">
  <meta name="theme-color" content="#0b3b66">
  <link rel="icon" href="/icons/icon-192.png">''')

a = s.index('function callServer(fnName) {')
b = s.index('function handleSessionExpired()')
s = s[:a] + '''// เดิมเรียกผ่าน Apps Script → ตอนนี้เรียก /api/rpc/<ชื่อฟังก์ชัน> ด้วยอาร์กิวเมนต์ชุดเดิม
function callServer(fnName) {
  var args = Array.prototype.slice.call(arguments, 1);
  function failWith(code) {
    var err = new Error(code);
    if (code === 'SESSION_EXPIRED') {
      handleSessionExpired();
    } else if (ERROR_TEXT[code]) {
      err.message = ERROR_TEXT[code];
    }
    return Promise.reject(err);
  }
  return fetch('/api/rpc/' + encodeURIComponent(fnName), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ args: args })
  }).then(function(res) {
    return res.json().catch(function() { return { ok: false, error: 'เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง (' + res.status + ')' }; });
  }, function() {
    return { ok: false, error: 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่' };
  }).then(function(data) {
    if (data && data.ok) return data.result;
    return failWith(String((data && data.error) || 'เกิดข้อผิดพลาด'));
  });
}

''' + s[b:]

# รูปเดิมใน Google Drive (ยังไม่ได้ย้าย): แสดงลิงก์ให้ admin
rep("""      : '<p class="text-muted">ไม่มีรูปภาพ</p>';

    var dmgHtml""", """      : '<p class="text-muted">ไม่มีรูปภาพ</p>';
    if (r.legacy_images_url && safeUrl(r.legacy_images_url)) {
      imagesHtml += '<p style="margin-top:6px;"><a href="' + safeUrl(r.legacy_images_url) + '" target="_blank" rel="noopener"><i class="fa-brands fa-google-drive"></i> รูปเดิมใน Google Drive (ระบบเก่า)</a></p>';
    }

    var dmgHtml""")

if 'google.script' in s:
    sys.exit('ยังมีการเรียก google.script เหลืออยู่')
open('public/report.html', 'w', encoding='utf-8', newline='\n').write(s)
print('เขียน public/report.html แล้ว', len(s), 'ตัวอักษร')
