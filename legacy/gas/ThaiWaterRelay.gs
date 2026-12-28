/* ====================================================================
   ส่งต่อข้อมูลระดับน้ำ/ฝนจาก ThaiWater (สสน.) ให้ NARAPEO FLOOD CARE
   ใช้สำหรับ "ประกาศเตือนภัยอัตโนมัติ" — สสน. ตอบ HTTP 429 เมื่อเรียกจาก Cloudflare โดยตรง
   จึงให้ Apps Script ดึงข้อมูลแล้วส่งเข้าระบบแทน

   ติดตั้ง:
   1. วางไฟล์นี้ในโปรเจกต์ Apps Script เดียวกับ SyncToSheet.gs
      (ใช้ Script properties FLOODCARE_URL / FLOODCARE_KEY ชุดเดียวกัน)
   2. Run relayThaiWater หนึ่งครั้ง ดูผลใน Execution log ต้องได้ ok: true
   3. Run installThaiWaterTrigger → ทำงานทุก 10 นาที
   ตรวจสอบ: หน้า /admin แท็บ "ระบบ" จะแสดงเวลาที่ได้รับข้อมูลน้ำล่าสุด
   ==================================================================== */

function relayThaiWater() {
  var props = PropertiesService.getScriptProperties();
  var base = String(props.getProperty('FLOODCARE_URL') || '').replace(/\/+$/, '');
  var key = props.getProperty('FLOODCARE_KEY');
  if (!base || !key) throw new Error('ยังไม่ได้ตั้งค่า FLOODCARE_URL / FLOODCARE_KEY ใน Script properties');

  var api = 'https://api-v3.thaiwater.net/api/v1/thaiwater30/public/';
  var res = UrlFetchApp.fetchAll([
    { url: api + 'waterlevel_load?province_code=96', muteHttpExceptions: true },
    { url: api + 'rain_24h?province_code=96', muteHttpExceptions: true }
  ]);
  var codes = res.map(function (r) { return r.getResponseCode(); });
  var body = {
    water: codes[0] === 200 ? JSON.parse(res[0].getContentText()) : null,
    rain: codes[1] === 200 ? JSON.parse(res[1].getContentText()) : null
  };
  if (!body.water && !body.rain) throw new Error('ThaiWater ตอบ HTTP ' + codes.join(', '));

  var out = UrlFetchApp.fetch(base + '/api/sync/thaiwater', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true
  });
  Logger.log('ThaiWater ' + codes.join(', ') + ' → FLOOD CARE HTTP ' + out.getResponseCode() + ' ' + out.getContentText());
  if (out.getResponseCode() !== 200) throw new Error('ส่งเข้าระบบไม่สำเร็จ: HTTP ' + out.getResponseCode());
}

function installThaiWaterTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'relayThaiWater') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('relayThaiWater').timeBased().everyMinutes(10).create();
}
