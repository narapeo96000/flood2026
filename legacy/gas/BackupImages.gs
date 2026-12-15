/* ====================================================================
   สำรองรูปรายงานจาก NARAPEO FLOOD CARE (R2) ลง Google Drive
   ที่เก็บหลักคือ R2 — Drive เป็นสำเนาสำรองสำหรับผู้บริหาร/เก็บหลักฐาน (ไฟล์เป็นส่วนตัว ไม่เปิดแชร์)

   ติดตั้ง:
   1. วางไฟล์นี้ในโปรเจกต์ Apps Script เดียวกับ SyncToSheet.gs
      (ใช้ Script properties FLOODCARE_URL / FLOODCARE_KEY ชุดเดียวกัน)
   2. Run ฟังก์ชัน installSyncTrigger อีกครั้ง (ใน SyncToSheet.gs) → ซิงก์ Sheet + สำรองรูปทุก 15 นาที
      หรือ Run backupImages เพื่อสำรองทันที
   โครงสร้างโฟลเดอร์: FLOOD CARE - รูปสำรอง / <วันที่รายงาน> <ชื่อสถานศึกษา> (<รหัสรายงาน 8 ตัวแรก>) / รูป
   รูปที่ถูกลบในระบบจะยังคงอยู่ใน Drive (เป็นสำเนาสำรอง)
   ==================================================================== */

var BACKUP_ROOT_NAME = 'FLOOD CARE - รูปสำรอง';

function backupImages() {
  var props = PropertiesService.getScriptProperties();
  var base = String(props.getProperty('FLOODCARE_URL') || '').replace(/\/+$/, '');
  var key = props.getProperty('FLOODCARE_KEY');
  if (!base || !key) throw new Error('ยังไม่ได้ตั้งค่า FLOODCARE_URL / FLOODCARE_KEY ใน Script properties');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return 0;        // รอบก่อนยังทำงานอยู่
  try {
    var root = backupRoot_(props);
    var since = props.getProperty('BACKUP_SINCE') || '';
    var after = props.getProperty('BACKUP_AFTER') || '';
    var started = Date.now(), saved = 0;
    var folderCache = {};

    while (Date.now() - started < 4 * 60 * 1000) {
      var url = base + '/api/sync/images-since?since=' + encodeURIComponent(since) + '&after=' + encodeURIComponent(after);
      var res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) throw new Error('ขอรายการรูปไม่สำเร็จ: HTTP ' + res.getResponseCode());
      var list = JSON.parse(res.getContentText()).images;
      if (!list.length) break;

      for (var i = 0; i < list.length; i++) {
        if (Date.now() - started > 4 * 60 * 1000) break;
        var im = list[i];
        var img = UrlFetchApp.fetch(base + '/api/images/' + im.id, { muteHttpExceptions: true });
        if (img.getResponseCode() === 200) {
          var folder = folderCache[im.report_id] || (folderCache[im.report_id] = reportFolder_(root, im));
          var blob = img.getBlob().setName(im.id.slice(0, 8) + '_' + (im.name || 'image'));
          folder.createFile(blob).setDescription('FLOOD CARE image ' + im.id);
          saved++;
        } else if (img.getResponseCode() !== 404) {
          throw new Error('ดาวน์โหลดรูปไม่สำเร็จ: HTTP ' + img.getResponseCode() + ' (จะลองใหม่รอบถัดไป)');
        }
        // บันทึกตำแหน่งทีละรูป: ถ้าหยุดกลางคัน รอบถัดไปทำต่อได้โดยไม่ซ้ำ
        since = im.created_at; after = im.id;
        props.setProperties({ BACKUP_SINCE: since, BACKUP_AFTER: after });
      }
      if (list.length < 100) break;
    }
    if (saved) Logger.log('สำรองรูปแล้ว ' + saved + ' ไฟล์');
    return saved;
  } finally {
    lock.releaseLock();
  }
}

function backupRoot_(props) {
  var id = props.getProperty('BACKUP_FOLDER_ID');
  if (id) {
    try { var f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { }
  }
  var folder = DriveApp.createFolder(BACKUP_ROOT_NAME);
  props.setProperty('BACKUP_FOLDER_ID', folder.getId());
  return folder;
}

function reportFolder_(root, im) {
  var tag = '(' + String(im.report_id).slice(0, 8) + ')';
  var it = root.searchFolders("title contains '" + tag + "'");
  if (it.hasNext()) return it.next();
  var name = [im.report_date || String(im.created_at).slice(0, 10), im.school_name || 'ไม่ระบุสถานศึกษา', tag].join(' ');
  return root.createFolder(name.replace(/[\\/]/g, '-').slice(0, 200));
}
