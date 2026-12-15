/* ====================================================================
   ย้ายรูปรายงานเดิมจาก Google Drive → NARAPEO FLOOD CARE (Cloudflare R2)
   ใช้ครั้งเดียว (รันซ้ำได้ ไฟล์ที่ย้ายแล้วจะถูกข้าม)

   ติดตั้ง:
   1. วางไฟล์นี้ในโปรเจกต์ Apps Script เดียวกับ SyncToSheet.gs
      (ใช้ Script properties FLOODCARE_URL / FLOODCARE_KEY ชุดเดียวกัน)
   2. ต้องรันด้วยบัญชี Google ที่เข้าถึงโฟลเดอร์รูปของระบบเดิมได้
   3. เลือกฟังก์ชัน migrateImages → Run → ดูผลที่ Execution log
   ==================================================================== */

function migrateImages() {
  var props = PropertiesService.getScriptProperties();
  var base = String(props.getProperty('FLOODCARE_URL') || '').replace(/\/+$/, '');
  var key = props.getProperty('FLOODCARE_KEY');
  if (!base || !key) throw new Error('ยังไม่ได้ตั้งค่า FLOODCARE_URL / FLOODCARE_KEY ใน Script properties');
  var auth = { Authorization: 'Bearer ' + key };

  var res = UrlFetchApp.fetch(base + '/api/sync/image-folders', { headers: auth, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('ขอรายการไม่สำเร็จ: HTTP ' + res.getResponseCode());
  var data = JSON.parse(res.getContentText());
  var done = {};
  data.imported.forEach(function (id) { done[id] = true; });

  var sent = 0, skipped = 0, failed = 0, started = Date.now();
  for (var i = 0; i < data.folders.length; i++) {
    var f = data.folders[i];
    var folder;
    try { folder = DriveApp.getFolderById(f.folder_id); }
    catch (e) { Logger.log('ข้ามรายงาน ' + f.report_id + ': เปิดโฟลเดอร์ไม่ได้'); failed++; continue; }
    var files = folder.getFiles();
    while (files.hasNext()) {
      if (Date.now() - started > 5 * 60 * 1000) {      // Apps Script จำกัด 6 นาที/ครั้ง → รันซ้ำเพื่อทำต่อ
        Logger.log('หมดเวลา: ส่งแล้ว ' + sent + ' ไฟล์ กรุณารัน migrateImages อีกครั้งเพื่อทำต่อ');
        return;
      }
      var file = files.next();
      var id = file.getId();
      if (done[id] || String(file.getMimeType()).indexOf('image/') !== 0) { skipped++; continue; }
      if (file.getSize() > 15 * 1024 * 1024) { Logger.log('ข้ามไฟล์ใหญ่เกิน 15MB: ' + file.getName()); skipped++; continue; }
      var up = UrlFetchApp.fetch(base + '/api/sync/images', {
        method: 'post',
        contentType: 'application/octet-stream',
        payload: file.getBlob().getBytes(),
        headers: {
          Authorization: auth.Authorization,
          'X-Report-Id': f.report_id,
          'X-File-Id': id,
          'X-File-Name': encodeURIComponent(file.getName())
        },
        muteHttpExceptions: true
      });
      if (up.getResponseCode() === 200) { sent++; done[id] = true; }
      else { failed++; Logger.log('ส่งไม่สำเร็จ ' + file.getName() + ': ' + up.getContentText()); }
    }
  }
  Logger.log('เสร็จสิ้น: ย้าย ' + sent + ' ไฟล์, ข้าม ' + skipped + ', ไม่สำเร็จ ' + failed);
}
