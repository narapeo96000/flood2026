/* ====================================================================
   ซิงก์รายงานจาก NARAPEO FLOOD CARE (Cloudflare) ลง Google Sheet
   ข้อมูลไหลทางเดียว: ระบบใหม่ → Sheet (แก้ใน Sheet จะไม่กลับไปที่ระบบ)

   ติดตั้ง (ครั้งเดียว):
   1. เปิด Google Sheet ที่ต้องการ → ส่วนขยาย → Apps Script → วางไฟล์นี้
   2. ตั้งค่าโปรเจกต์ (รูปเฟือง) → Script properties → เพิ่ม
        FLOODCARE_URL  = https://flood2026.narapeo96000.workers.dev
        FLOODCARE_KEY  = (ค่าเดียวกับ secret SHEETS_SYNC_KEY ของ Worker)
   3. เลือกฟังก์ชัน installSyncTrigger → Run (อนุญาตสิทธิ์) → จะซิงก์ทุก 15 นาที
      (ถ้าวาง BackupImages.gs ไว้ด้วย จะสำรองรูปลง Drive ในรอบเดียวกัน)
   ซิงก์ทันที: เลือก syncFloodCare → Run
   ==================================================================== */

var SYNC_SHEET_NAME = 'รายงาน (FLOOD CARE)';

function syncFloodCare() {
  var props = PropertiesService.getScriptProperties();
  var base = String(props.getProperty('FLOODCARE_URL') || '').replace(/\/+$/, '');
  var key = props.getProperty('FLOODCARE_KEY');
  if (!base || !key) throw new Error('ยังไม่ได้ตั้งค่า FLOODCARE_URL / FLOODCARE_KEY ใน Script properties');

  var res = UrlFetchApp.fetch(base + '/api/sync/reports', {
    headers: { Authorization: 'Bearer ' + key },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('ซิงก์ไม่สำเร็จ: HTTP ' + res.getResponseCode());
  var data = JSON.parse(res.getContentText());

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SYNC_SHEET_NAME) || ss.insertSheet(SYNC_SHEET_NAME);
  var all = [data.headers].concat(data.rows);
  var width = data.headers.length;

  sheet.clearContents();
  // รหัสหน่วยงานเป็นข้อความ (ไม่ให้เลข 0 นำหน้าหาย)
  sheet.getRange(1, 3, Math.max(all.length, 1), 1).setNumberFormat('@');
  sheet.getRange(1, 1, all.length, width).setValues(all.map(function (r) {
    return r.map(function (v) { return v === null || v === undefined ? '' : v; });
  }));
  sheet.getRange(1, 1, 1, width).setFontWeight('bold').setBackground('#e2e8f0');
  sheet.setFrozenRows(1);
  sheet.getRange(1, width + 2).setValue('ซิงก์ล่าสุด: ' + Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/yyyy HH:mm'));
  return data.rows.length;
}

function installSyncTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['syncFloodCare', 'syncAll'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncAll').timeBased().everyMinutes(15).create();
  syncAll();
}

/** ซิงก์ Sheet แล้วสำรองรูปลง Drive (ถ้ามีไฟล์ BackupImages.gs ในโปรเจกต์) */
function syncAll() {
  syncFloodCare();
  if (typeof backupImages === 'function') backupImages();
}
