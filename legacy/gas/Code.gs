/* ====================================================================
   ระบบรายงานอุทกภัย FLOOD CARE — โค้ดฝั่งเซิร์ฟเวอร์ (รวมไฟล์เดียว)
   วางไฟล์นี้เป็นไฟล์ .gs ไฟล์เดียวในโปรเจกต์ Apps Script (ลบไฟล์ .gs เดิมทั้งหมดก่อน)
   คู่กับไฟล์ HTML ชื่อ Index ไฟล์เดียว — ดูขั้นตอนใน README.txt
   ==================================================================== */

/* ##################################################################
   ส่วน: Code.gs
   ################################################################## */

/* ====================================================================
   Code.gs — Entry point: doGet + include helper  (ปรับปรุง)
   ==================================================================== */

// ไฟล์ HTML ที่อนุญาตให้ include ได้ ← แก้ให้ตรงกับไฟล์จริงในโปรเจกต์
var INCLUDE_WHITELIST_ = [];   // ฉบับไฟล์เดียว: CSS/JS อยู่ใน Index.html แล้ว

// ตั้งเป็น true เฉพาะเมื่อต้องฝังหน้าเว็บใน iframe (เช่น Google Sites)
var ALLOW_IFRAME_ = false;

function doGet(e) {
  ensureSheets_();

  var html = HtmlService.createTemplateFromFile('Index').evaluate()
    .setTitle('ระบบรายงานอุทกภัย FLOOD CARE')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');

  if (ALLOW_IFRAME_) {
    html.setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  return html;
}

// ชื่อลงท้าย _ → เรียกจาก google.script.run ไม่ได้ แต่ยังใช้ใน scriptlet <?!= include_('...') ?> ได้
function include_(filename) {
  if (INCLUDE_WHITELIST_.indexOf(filename) === -1) {
    throw new Error('include not allowed: ' + filename);
  }
  // ใช้ template เพื่อให้ scriptlet ในไฟล์ย่อยทำงานด้วย
  return HtmlService.createTemplateFromFile(filename).evaluate().getContent();
}

// รัน initSheets_ เฉพาะครั้งแรก หรือเมื่อเลข SCHEMA_VERSION_ ใน Setup.gs เปลี่ยน (เติมคอลัมน์ใหม่ให้อัตโนมัติ)
function ensureSheets_() {
  var props = PropertiesService.getScriptProperties();
  var want = String(SCHEMA_VERSION_);
  if (props.getProperty('SCHEMA_VERSION') === want) return;

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (props.getProperty('SCHEMA_VERSION') === want) return; // มีคนทำไปแล้วระหว่างรอ lock
    initSheets_();
    props.setProperty('SCHEMA_VERSION', want);
  } finally {
    lock.releaseLock();
  }
}


/* ##################################################################
   ส่วน: Setup.gs
   ################################################################## */

/* ====================================================================
   Setup.gs — สร้าง Sheets + Drive folder อัตโนมัติ  (ปรับปรุง)
   ==================================================================== */

// เพิ่มเลขนี้ทุกครั้งที่แก้ SHEET_CONFIG → ระบบจะเติมคอลัมน์ใหม่ให้ชีตเดิมอัตโนมัติครั้งถัดไปที่มีคนเปิดหน้าเว็บ
var SCHEMA_VERSION_ = 8;

// true เฉพาะตอนทดสอบ: insertSampleData() จะ "ลบข้อมูลจริงทั้งหมด" แล้วใส่ข้อมูลตัวอย่าง
var ALLOW_SAMPLE_DATA_ = false;

var SHEET_CONFIG = {
  'ผู้ใช้': ['id', 'username', 'password_hash', 'fullname', 'role', 'province', 'district', 'school_id', 'email', 'active', 'created_at'],
  'สถานศึกษา': ['id', 'name', 'province', 'district', 'address', 'lat', 'lng', 'contact', 'active',
                'school_code',                               // v4
                'place_type'],                               // v7 ประเภทหน่วยงาน
  'รายงานน้ำท่วม': ['id', 'school_id', 'school_name', 'province', 'district', 'reporter_id', 'reporter_name', 'report_date', 'flood_start', 'flood_end', 'water_level_cm', 'flood_area_rai', 'affected_rooms', 'affected_students', 'affected_staff', 'flood_cause', 'affiliation', 'description', 'image_folder_id', 'status', 'approved_by', 'approved_at', 'created_at',
                    'reporter_phone',                        // v2
                    'school_code', 'lat', 'lng',             // v4
                    'teaching_status',                       // v5 สถานะการเรียนการสอน
                    'place_type',                            // v7 ประเภทหน่วยงาน (โรงเรียน/วัด/มัสยิด/ศพด.)
                    'village', 'moo', 'subdistrict'],        // v8 ที่อยู่ (ใช้กับวัด/มัสยิด)
  'ความเสียหาย': ['id', 'report_id', 'damage_type', 'item_name', 'quantity', 'unit', 'unit_price', 'total_price', 'note',
                  'updated_by', 'updated_at'],               // v2
  'จังหวัด': ['id', 'name', 'region'],
  'อำเภอ': ['id', 'province_id', 'name'],
  'การแจ้งเตือน': ['id', 'type', 'message', 'target_role', 'target_province', 'related_id', 'created_at', 'read_by',
                   'target_user'],                           // v2
  'สถานะโรงเรียน': ['id', 'date', 'school_name', 'province', 'district', 'affiliation', 'status', 'note', 'reporter_name', 'reporter_phone', 'created_at', 'updated_at',
                    'created_by',                             // v3
                    'school_id'],                             // v6 ผูกกับทะเบียนสถานศึกษา
  'ตั้งค่า': ['key', 'value']
};

/* ---------------- ป้องกันฟังก์ชันสำหรับผู้ดูแลระบบ ---------------- */
// ฟังก์ชันที่ชื่อไม่ลงท้าย _ ถูกเรียกจากหน้าเว็บได้ (google.script.run) แม้ไม่ได้ล็อกอิน
// ฟังก์ชันนี้อนุญาตเฉพาะเจ้าของสคริปต์ที่รันจาก Apps Script editor
// (ใช้ได้เมื่อ deploy web app แบบ "Execute as: Me" ตามที่ระบบนี้ใช้)
function assertOwner_() {
  var active = '', effective = '';
  try {
    active = Session.getActiveUser().getEmail();
    effective = Session.getEffectiveUser().getEmail();
  } catch (e) { }
  if (!active || active !== effective) {
    throw new Error('ฟังก์ชันนี้รันได้จาก Apps Script editor โดยเจ้าของสคริปต์เท่านั้น');
  }
}

/* ---------------- Spreadsheet / Drive ---------------- */

var _ss_ = null;   // เก็บไว้ใช้ซ้ำภายในการเรียก 1 ครั้ง (เดิมเปิดไฟล์ใหม่ทุกครั้งที่เรียก getSheet_)

function getOrCreateSpreadsheet_() {
  if (_ss_) return _ss_;
  var ss = SpreadsheetApp.getActive();          // กรณีผูกกับ Sheet (container-bound)
  if (ss) return (_ss_ = ss);

  var props = PropertiesService.getScriptProperties();
  var ssId = props.getProperty('SPREADSHEET_ID');
  if (ssId) {
    try { return (_ss_ = SpreadsheetApp.openById(ssId)); } catch (e) { /* ถูกลบ → สร้างใหม่ */ }
  }
  ss = SpreadsheetApp.create('ระบบรายงานอุทกภัย FLOOD CARE');
  props.setProperty('SPREADSHEET_ID', ss.getId());
  return (_ss_ = ss);
}

function getOrCreateDriveFolder_() {
  var props = PropertiesService.getScriptProperties();
  var folderId = props.getProperty('DRIVE_FOLDER_ID');
  if (folderId) {
    try {
      var f = DriveApp.getFolderById(folderId);
      if (!f.isTrashed()) return f;
    } catch (e) { /* ถูกลบ */ }
  }
  var folder = DriveApp.createFolder('รายงานอุทกภัย-รูปภาพ');
  props.setProperty('DRIVE_FOLDER_ID', folder.getId());
  return folder;
}

/* ---------------- สร้าง / อัปเกรดโครงสร้างชีต ---------------- */

// เติมคอลัมน์ที่ยังไม่มีต่อท้าย โดยไม่ยุ่งกับข้อมูลเดิม
function ensureHeaders_(sheet, headers) {
  var lastCol = sheet.getLastColumn();
  var existing = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
  var missing = headers.filter(function (h) { return existing.indexOf(h) === -1; });
  if (!missing.length) return [];
  sheet.getRange(1, lastCol + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
  return missing;
}

// เรียกจาก Code.gs (ensureSheets_) — ชื่อลงท้าย _ จึงเรียกจากหน้าเว็บโดยตรงไม่ได้
function initSheets_() {
  var ss = getOrCreateSpreadsheet_();

  Object.keys(SHEET_CONFIG).forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.setFrozenRows(1);
    }
    var added = ensureHeaders_(sheet, SHEET_CONFIG[name]);
    if (added.length) console.log('ชีต %s: เพิ่มคอลัมน์ %s', name, added.join(', '));
  });

  var defaultSheet = ss.getSheetByName('Sheet1') || ss.getSheetByName('ชีต1');
  if (defaultSheet && ss.getSheets().length > 1 && defaultSheet.getLastRow() === 0) {
    ss.deleteSheet(defaultSheet);   // ลบเฉพาะเมื่อว่างจริง
  }

  getOrCreateDriveFolder_();
  createDefaultAdmin_(ss);
  return ss.getId();
}

// รันเองจาก editor ได้: เลือก setup แล้วกด ▶ Run (รหัส admin เริ่มต้นจะแสดงใน Execution log)
function setup() {
  assertOwner_();
  var id = initSheets_();
  PropertiesService.getScriptProperties().setProperty('SCHEMA_VERSION', String(SCHEMA_VERSION_));
  Logger.log('✅ ตั้งค่าเรียบร้อย Spreadsheet ID: ' + id);
}

// เดิมสร้าง admin/admin1234 ซึ่งเป็นรหัสที่เดาได้ → ตอนนี้สุ่มรหัส แล้วแสดงใน Execution log (เห็นเฉพาะเจ้าของสคริปต์)
function createDefaultAdmin_(ss) {
  var sheet = ss.getSheetByName('ผู้ใช้');
  if (sheet.getLastRow() > 1) return;   // มีผู้ใช้แล้ว

  var password = newToken_().slice(0, 12);
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var v = {
    id: Utilities.getUuid(), username: 'admin', password_hash: hashPasswordV2_(password),
    fullname: 'ผู้ดูแลระบบ', role: 'admin', active: 'true', created_at: new Date().toISOString()
  };
  sheet.appendRow(headers.map(function (h) { return v[h] !== undefined ? v[h] : ''; }));
  console.log('สร้างผู้ดูแลระบบเริ่มต้น: username = admin  password = %s  (กรุณาเปลี่ยนรหัสทันทีหลังเข้าสู่ระบบ)', password);
  Logger.log('ผู้ดูแลระบบเริ่มต้น: admin / ' + password);
}

// แฮชแบบเดิม (SHA-256 ไม่มี salt) — เก็บไว้ให้ตรวจรหัสเก่าได้ แล้ว AuthService จะอัปเกรดเป็น v2 ตอนล็อกอิน
function hashPassword_(password) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, password, Utilities.Charset.UTF_8);
  return raw.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

/* ====================================================================
   insertSampleData() — ข้อมูลตัวอย่างสำหรับทดสอบระบบ
   ⚠️ ลบข้อมูลจังหวัด อำเภอ สถานศึกษา รายงาน ความเสียหาย และการแจ้งเตือนทั้งหมด
   วิธีใช้: ตั้ง ALLOW_SAMPLE_DATA_ = true → รันจาก editor → ตั้งกลับเป็น false
   ==================================================================== */
function insertSampleData() {
  assertOwner_();
  if (!ALLOW_SAMPLE_DATA_) throw new Error('ปิดอยู่: ตั้ง ALLOW_SAMPLE_DATA_ = true ก่อน (ใช้กับระบบทดสอบเท่านั้น)');

  initSheets_();
  var ss = getOrCreateSpreadsheet_();
  var now = new Date();

  function resetSheet(name) {
    var sh = ss.getSheetByName(name);
    if (sh.getLastRow() > 1) sh.deleteRows(2, sh.getLastRow() - 1);
    return sh;
  }
  // เขียนตามชื่อคอลัมน์ ไม่ผูกกับลำดับ
  function writeRows(sh, keys, rows) {
    if (!rows.length) return;
    var headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    var out = rows.map(function (r) {
      var o = {}; keys.forEach(function (k, i) { o[k] = r[i]; });
      return headers.map(function (h) { return o[h] !== undefined ? o[h] : ''; });
    });
    sh.getRange(sh.getLastRow() + 1, 1, out.length, headers.length).setValues(out);
  }

  // ======== 1. จังหวัด ========
  var provinces = [
    ['prov-cm', 'เชียงใหม่', 'ภาคเหนือ'], ['prov-lp', 'ลำปาง', 'ภาคเหนือ'], ['prov-pk', 'พิษณุโลก', 'ภาคเหนือ'],
    ['prov-nb', 'นครสวรรค์', 'ภาคกลาง'], ['prov-pt', 'พระนครศรีอยุธยา', 'ภาคกลาง'],
    ['prov-nk', 'นครราชสีมา', 'ภาคตะวันออกเฉียงเหนือ'], ['prov-kk', 'ขอนแก่น', 'ภาคตะวันออกเฉียงเหนือ'],
    ['prov-ut', 'อุบลราชธานี', 'ภาคตะวันออกเฉียงเหนือ'], ['prov-sk', 'สุราษฎร์ธานี', 'ภาคใต้'],
    ['prov-nt', 'นครศรีธรรมราช', 'ภาคใต้']
  ];
  writeRows(resetSheet('จังหวัด'), ['id', 'name', 'region'], provinces);

  // ======== 2. อำเภอ ========
  var districts = [
    ['dist-cm-01', 'prov-cm', 'เมืองเชียงใหม่'], ['dist-cm-02', 'prov-cm', 'แม่แตง'], ['dist-cm-03', 'prov-cm', 'สันทราย'], ['dist-cm-04', 'prov-cm', 'ฝาง'],
    ['dist-lp-01', 'prov-lp', 'เมืองลำปาง'], ['dist-lp-02', 'prov-lp', 'แม่เมาะ'], ['dist-lp-03', 'prov-lp', 'เกาะคา'],
    ['dist-pk-01', 'prov-pk', 'เมืองพิษณุโลก'], ['dist-pk-02', 'prov-pk', 'บางระกำ'], ['dist-pk-03', 'prov-pk', 'พรหมพิราม'],
    ['dist-nb-01', 'prov-nb', 'เมืองนครสวรรค์'], ['dist-nb-02', 'prov-nb', 'บรรพตพิสัย'],
    ['dist-nk-01', 'prov-nk', 'เมืองนครราชสีมา'], ['dist-nk-02', 'prov-nk', 'ปักธงชัย'], ['dist-nk-03', 'prov-nk', 'โชคชัย'],
    ['dist-kk-01', 'prov-kk', 'เมืองขอนแก่น'], ['dist-kk-02', 'prov-kk', 'บ้านฝาง'],
    ['dist-ut-01', 'prov-ut', 'เมืองอุบลราชธานี'], ['dist-ut-02', 'prov-ut', 'วารินชำราบ'],
    ['dist-sk-01', 'prov-sk', 'เมืองสุราษฎร์ธานี'], ['dist-sk-02', 'prov-sk', 'กาญจนดิษฐ์'],
    ['dist-nt-01', 'prov-nt', 'เมืองนครศรีธรรมราช'], ['dist-nt-02', 'prov-nt', 'ปากพนัง']
  ];
  writeRows(resetSheet('อำเภอ'), ['id', 'province_id', 'name'], districts);

  // ======== 3. สถานศึกษา ========
  var schools = [
    ['sc-01', 'โรงเรียนวิชัยวิทยา', 'เชียงใหม่', 'เมืองเชียงใหม่', '123 ถ.นิมมานเหมิน ต.สุเทพ', 18.7883, 98.9853, '053-123456', 'true'],
    ['sc-02', 'โรงเรียนแม่แตงวิทยาคม', 'เชียงใหม่', 'แม่แตง', '45 ต.อินทขิล อ.แม่แตง', 19.0712, 98.9440, '053-234567', 'true'],
    ['sc-03', 'โรงเรียนสันทรายวิทยาคม', 'เชียงใหม่', 'สันทราย', '88 ถ.เชียงใหม่-พร้าว', 18.8576, 99.0169, '053-345678', 'true'],
    ['sc-04', 'โรงเรียนลำปางกัลยาณี', 'ลำปาง', 'เมืองลำปาง', '300 ถ.ฉัตรไชย ต.หัวเวียง', 18.2888, 99.4980, '054-111222', 'true'],
    ['sc-05', 'โรงเรียนเกาะคาประชานุเคราะห์', 'ลำปาง', 'เกาะคา', '1 ต.เกาะคา อ.เกาะคา', 18.2166, 99.3480, '054-222333', 'true'],
    ['sc-06', 'โรงเรียนพิษณุโลกพิทยาคม', 'พิษณุโลก', 'เมืองพิษณุโลก', '89 ถ.บรมไตรโลกนาถ', 16.8211, 100.2659, '055-300111', 'true'],
    ['sc-07', 'โรงเรียนบางระกำวิทยศึกษา', 'พิษณุโลก', 'บางระกำ', '1 ถ.บางระกำ-คลองหาด', 16.7142, 100.1128, '055-391234', 'true'],
    ['sc-08', 'โรงเรียนนครสวรรค์', 'นครสวรรค์', 'เมืองนครสวรรค์', '1 ถ.โกสีย์ ต.ปากน้ำโพ', 15.7047, 100.1371, '056-222560', 'true'],
    ['sc-09', 'โรงเรียนราชสีมาวิทยาลัย', 'นครราชสีมา', 'เมืองนครราชสีมา', '2 ถ.ราชสีมา ต.ในเมือง', 14.9777, 102.0978, '044-241036', 'true'],
    ['sc-10', 'โรงเรียนปักธงชัยประชานิรมิต', 'นครราชสีมา', 'ปักธงชัย', '1 ม.1 ต.เมืองปัก', 14.7137, 102.0441, '044-441234', 'true'],
    ['sc-11', 'โรงเรียนขอนแก่นวิทยายน', 'ขอนแก่น', 'เมืองขอนแก่น', '5 ถ.หน้าเมือง ต.ในเมือง', 16.4322, 102.8236, '043-221111', 'true'],
    ['sc-12', 'โรงเรียนอุบลวิทยาคม', 'อุบลราชธานี', 'เมืองอุบลราชธานี', '2 ถ.พโลชัย ต.ในเมือง', 15.2287, 104.8590, '045-254444', 'true'],
    ['sc-13', 'โรงเรียนสุราษฎร์ธานี', 'สุราษฎร์ธานี', 'เมืองสุราษฎร์ธานี', '1 ถ.ดอนนก ต.ตลาด', 9.1382, 99.3219, '077-272480', 'true'],
    ['sc-14', 'โรงเรียนนครศรีธรรมราชวิทยาลัย', 'นครศรีธรรมราช', 'เมืองนครศรีธรรมราช', '1 ถ.ราชดำเนิน ต.ในเมือง', 8.4321, 99.9631, '075-356444', 'true']
  ];
  writeRows(resetSheet('สถานศึกษา'), ['id', 'name', 'province', 'district', 'address', 'lat', 'lng', 'contact', 'active'], schools);

  // ======== 4. ผู้ใช้ตัวอย่าง (ไม่ลบผู้ใช้เดิม และไม่เพิ่มซ้ำถ้ามีแล้ว) ========
  // ใช้รหัสสุ่มร่วมกันชุดเดียว แทน "1234" เผื่อเผลอรันบนระบบจริง
  var userSheet = ss.getSheetByName('ผู้ใช้');
  var existingNames = getSheetData_('ผู้ใช้').map(function (u) { return String(u.username); });
  var samplePw = newToken_().slice(0, 10);
  var sampleUsers = [
    ['reporter_vc', 'นายวิชัย แสงทอง', 'เชียงใหม่', 'เมืองเชียงใหม่', 'sc-01', 'wichai@school.ac.th'],
    ['reporter_mt', 'นางสาวมณี ดาวเรือง', 'เชียงใหม่', 'แม่แตง', 'sc-02', 'manee@school.ac.th'],
    ['reporter_lp', 'นายสมศักดิ์ พงษ์ไพร', 'ลำปาง', 'เมืองลำปาง', 'sc-04', 'somsak@school.ac.th'],
    ['reporter_pk', 'นางปราณี ศรีสุข', 'พิษณุโลก', 'บางระกำ', 'sc-07', 'pranee@school.ac.th'],
    ['reporter_nk', 'นายอรรถพล มาลัย', 'นครราชสีมา', 'ปักธงชัย', 'sc-10', 'attapol@school.ac.th'],
    ['reporter_kk', 'นางสาวภัทรา สว่าง', 'ขอนแก่น', 'เมืองขอนแก่น', 'sc-11', 'phattra@school.ac.th']
  ].filter(function (u) { return existingNames.indexOf(u[0]) === -1; }).map(function (u) {
    return [Utilities.getUuid(), u[0], hashPasswordV2_(samplePw), u[1], 'reporter', u[2], u[3], u[4], u[5], 'true', now.toISOString()];
  });
  writeRows(userSheet, ['id', 'username', 'password_hash', 'fullname', 'role', 'province', 'district', 'school_id', 'email', 'active', 'created_at'], sampleUsers);

  // ======== 5. รายงานน้ำท่วม ========
  // สังกัดใช้ค่าเดียวกับตัวเลือกในฟอร์ม (เดิมเป็น 'สพม.เชียงใหม่' ซึ่งไม่ตรงกับตัวเลือก)
  var R = ['id', 'school_id', 'school_name', 'province', 'district', 'reporter_id', 'reporter_name', 'report_date', 'flood_start', 'flood_end',
           'water_level_cm', 'flood_area_rai', 'affected_rooms', 'affected_students', 'affected_staff', 'flood_cause', 'affiliation', 'description',
           'image_folder_id', 'status', 'approved_by', 'approved_at', 'created_at'];
  function iso(d) { return new Date(d).toISOString(); }
  var sampleReports = [
    ['rp-01', 'sc-01', 'โรงเรียนวิชัยวิทยา', 'เชียงใหม่', 'เมืองเชียงใหม่', 'reporter_vc', 'นายวิชัย แสงทอง', '2026-03-10', '2026-03-10', '2026-03-14', 45, 8.5, 6, 280, 18, 'ฝนตกหนัก', 'สพม.นธ', 'น้ำจากลำน้ำปิงล้นตลิ่งเข้าท่วมบริเวณชั้น 1 อาคารเรียน จำนวน 4 ห้อง และสนามกีฬา', '', 'approved', 'admin', iso('2026-03-11'), iso('2026-03-10')],
    ['rp-02', 'sc-02', 'โรงเรียนแม่แตงวิทยาคม', 'เชียงใหม่', 'แม่แตง', 'reporter_mt', 'นางสาวมณี ดาวเรือง', '2026-03-12', '2026-03-11', '2026-03-16', 62, 12.0, 8, 420, 25, 'น้ำป่าไหลหลาก', 'สพป.นธ 1', 'น้ำป่าไหลหลากจากดอยฉิม ท่วมสูงถึง 62 ซม. บริเวณอาคาร 2 และห้องน้ำทั้งหมด สนามเด็กเล่นและโรงอาหารได้รับความเสียหาย', '', 'approved', 'admin', iso('2026-03-13'), iso('2026-03-12')],
    ['rp-03', 'sc-04', 'โรงเรียนลำปางกัลยาณี', 'ลำปาง', 'เมืองลำปาง', 'reporter_lp', 'นายสมศักดิ์ พงษ์ไพร', '2026-03-15', '2026-03-14', '', 30, 5.0, 3, 150, 12, 'น้ำล้นตลิ่ง', 'สพม.นธ', 'น้ำวังล้นตลิ่งหลังฝนตกต่อเนื่อง 3 วัน ท่วมชั้นล่างอาคาร 1 ระบบไฟฟ้าได้รับความเสียหาย', '', 'pending', '', '', iso('2026-03-15')],
    ['rp-04', 'sc-07', 'โรงเรียนบางระกำวิทยศึกษา', 'พิษณุโลก', 'บางระกำ', 'reporter_pk', 'นางปราณี ศรีสุข', '2026-03-08', '2026-03-07', '2026-03-12', 78, 15.0, 10, 560, 32, 'ฝนตกหนัก', 'สพป.นธ 2', 'น้ำยมเอ่อล้นท่วมโรงเรียนสูงถึง 78 ซม. ห้องเรียนและอุปกรณ์การศึกษาได้รับความเสียหายอย่างหนัก', '', 'approved', 'admin', iso('2026-03-09'), iso('2026-03-08')],
    ['rp-05', 'sc-10', 'โรงเรียนปักธงชัยประชานิรมิต', 'นครราชสีมา', 'ปักธงชัย', 'reporter_nk', 'นายอรรถพล มาลัย', '2026-03-20', '2026-03-19', '', 25, 3.0, 2, 95, 8, 'ระบบระบายน้ำไม่ดี', 'อปท./เทศบาล', 'ท่อระบายน้ำอุดตัน ทำให้น้ำขังบริเวณสนามหน้าอาคาร 1 ชั้นล่าง ขณะนี้กำลังดำเนินการแก้ไข', '', 'pending', '', '', iso('2026-03-20')],
    ['rp-06', 'sc-11', 'โรงเรียนขอนแก่นวิทยายน', 'ขอนแก่น', 'เมืองขอนแก่น', 'reporter_kk', 'นางสาวภัทรา สว่าง', '2026-03-18', '2026-03-17', '2026-03-21', 52, 9.0, 7, 310, 20, 'ฝนตกหนัก', 'สพม.นธ', 'ฝนตกหนักติดต่อกัน 2 วัน น้ำชีเอ่อล้นท่วมพื้นที่บริเวณใกล้โรงเรียน ห้องสมุดและห้องวิทยาศาสตร์ได้รับความเสียหาย', '', 'rejected', 'admin', iso('2026-03-19'), iso('2026-03-18')],
    ['rp-07', 'sc-03', 'โรงเรียนสันทรายวิทยาคม', 'เชียงใหม่', 'สันทราย', 'reporter_vc', 'นายวิชัย แสงทอง', '2026-03-22', '2026-03-22', '', 18, 2.0, 1, 45, 3, 'น้ำล้นตลิ่ง', 'สพม.นธ', 'น้ำท่วมขังบริเวณลานจอดรถและทางเข้าโรงเรียน ระดับน้ำเพิ่มขึ้นอย่างรวดเร็ว', '', 'pending', '', '', iso('2026-03-22')],
    ['rp-08', 'sc-14', 'โรงเรียนนครศรีธรรมราชวิทยาลัย', 'นครศรีธรรมราช', 'เมืองนครศรีธรรมราช', 'reporter_vc', 'นายวิชัย แสงทอง', '2026-03-05', '2026-03-04', '2026-03-07', 90, 20.0, 12, 680, 45, 'น้ำป่าไหลหลาก', 'สอศ.', 'น้ำป่าไหลหลากจากเทือกเขาหลวง สร้างความเสียหายรุนแรงทั่วทั้งโรงเรียน อาคารเรียน 3 หลังได้รับความเสียหาย', '', 'approved', 'admin', iso('2026-03-06'), iso('2026-03-05')]
  ];
  writeRows(resetSheet('รายงานน้ำท่วม'), R, sampleReports);

  // ======== 6. ความเสียหาย ========
  var D = ['id', 'report_id', 'damage_type', 'item_name', 'quantity', 'unit', 'unit_price', 'total_price', 'note'];
  var damages = [
    ['rp-01', 'อาคาร/สิ่งปลูกสร้าง', 'ซ่อมแซมพื้นห้องเรียน', 4, 'ห้อง', 25000, 'พื้นปูนเสียหายจากน้ำท่วม'],
    ['rp-01', 'อุปกรณ์การเรียน', 'โต๊ะนักเรียน', 40, 'ตัว', 1500, 'ชำรุดใช้งานไม่ได้'],
    ['rp-01', 'อุปกรณ์การเรียน', 'เก้าอี้นักเรียน', 40, 'ตัว', 800, ''],
    ['rp-01', 'วัสดุครุภัณฑ์', 'หนังสือและสื่อการเรียน', 200, 'ชุด', 350, 'เสียหายจากน้ำ'],
    ['rp-02', 'อาคาร/สิ่งปลูกสร้าง', 'ซ่อมแซมอาคารเรียน 2', 1, 'หลัง', 180000, 'ฉาบปูนผนัง ทาสี ซ่อมประตูหน้าต่าง'],
    ['rp-02', 'ระบบไฟฟ้า', 'ซ่อมแซมระบบไฟฟ้าชั้นล่าง', 1, 'รายการ', 45000, 'สายไฟและอุปกรณ์ไฟฟ้าเสียหาย'],
    ['rp-02', 'สนามกีฬา', 'ซ่อมแซมสนามกีฬา', 1, 'สนาม', 60000, 'พื้นสนามเสียหาย'],
    ['rp-02', 'อุปกรณ์การเรียน', 'คอมพิวเตอร์', 5, 'เครื่อง', 15000, 'เสียหายจากน้ำท่วม'],
    ['rp-04', 'อาคาร/สิ่งปลูกสร้าง', 'ซ่อมแซมอาคารเรียน', 2, 'หลัง', 220000, 'เสียหายหนักทั้ง 2 หลัง'],
    ['rp-04', 'ระบบไฟฟ้า', 'ซ่อมระบบไฟฟ้าทั้งหมด', 1, 'รายการ', 85000, ''],
    ['rp-04', 'อุปกรณ์การเรียน', 'เครื่องมือวิทยาศาสตร์', 1, 'ชุด', 120000, 'เสียหายทั้งหมด'],
    ['rp-04', 'วัสดุครุภัณฑ์', 'โต๊ะเก้าอี้นักเรียน', 100, 'ชุด', 2200, ''],
    ['rp-04', 'ระบบประปา', 'ซ่อมแซมระบบประปาภายใน', 1, 'รายการ', 30000, ''],
    ['rp-06', 'วัสดุครุภัณฑ์', 'หนังสือห้องสมุด', 500, 'เล่ม', 250, 'น้ำท่วมห้องสมุด'],
    ['rp-06', 'อุปกรณ์การเรียน', 'อุปกรณ์ห้องวิทยาศาสตร์', 1, 'ชุด', 95000, 'เสียหายจากน้ำ'],
    ['rp-06', 'อาคาร/สิ่งปลูกสร้าง', 'ซ่อมแซมพื้นและผนัง', 2, 'ห้อง', 35000, ''],
    ['rp-08', 'อาคาร/สิ่งปลูกสร้าง', 'ซ่อมแซมอาคารเรียน 3 หลัง', 3, 'หลัง', 280000, 'เสียหายรุนแรง'],
    ['rp-08', 'ระบบไฟฟ้า', 'ติดตั้งระบบไฟฟ้าใหม่', 1, 'รายการ', 120000, 'เสียหายทั้งหมด'],
    ['rp-08', 'ระบบประปา', 'ซ่อมแซมระบบประปา', 1, 'รายการ', 45000, ''],
    ['rp-08', 'อุปกรณ์การเรียน', 'เฟอร์นิเจอร์และอุปกรณ์ห้องเรียน', 200, 'ชุด', 3500, ''],
    ['rp-08', 'ถนน/ทางเดิน', 'ซ่อมแซมถนนภายในโรงเรียน', 1, 'รายการ', 80000, '']
  ].map(function (d) {   // คำนวณยอดรวมจากจำนวน × ราคา แทนการพิมพ์เอง
    return [Utilities.getUuid(), d[0], d[1], d[2], d[3], d[4], d[5], d[3] * d[5], d[6]];
  });
  writeRows(resetSheet('ความเสียหาย'), D, damages);

  // ======== 7. การแจ้งเตือนตัวอย่าง ========
  var N = ['id', 'type', 'message', 'target_role', 'target_province', 'related_id', 'created_at', 'read_by'];
  var notifs = [
    ['new_report', 'รายงานใหม่จากโรงเรียนวิชัยวิทยา (เชียงใหม่)', 'admin', 'เชียงใหม่', 'rp-01', iso('2026-03-10')],
    ['new_report', 'รายงานใหม่จากโรงเรียนแม่แตงวิทยาคม (เชียงใหม่)', 'admin', 'เชียงใหม่', 'rp-02', iso('2026-03-12')],
    ['new_report', 'รายงานใหม่จากโรงเรียนบางระกำวิทยศึกษา (พิษณุโลก)', 'admin', 'พิษณุโลก', 'rp-04', iso('2026-03-08')],
    ['status_change', 'รายงานจากโรงเรียนวิชัยวิทยา อนุมัติแล้ว', 'reporter', 'เชียงใหม่', 'rp-01', iso('2026-03-11')],
    ['new_report', 'รายงานใหม่จากโรงเรียนปักธงชัยประชานิรมิต (นครราชสีมา)', 'admin', 'นครราชสีมา', 'rp-05', iso('2026-03-20')],
    ['new_report', 'รายงานใหม่จากโรงเรียนสันทรายวิทยาคม (เชียงใหม่)', 'admin', 'เชียงใหม่', 'rp-07', iso('2026-03-22')],
    ['new_report', 'รายงานใหม่จากโรงเรียนนครศรีธรรมราชวิทยาลัย', 'admin', '', 'rp-08', iso('2026-03-05')]
  ].map(function (n) { return [Utilities.getUuid()].concat(n).concat(['']); });
  writeRows(resetSheet('การแจ้งเตือน'), N, notifs);

  Logger.log('✅ เพิ่มข้อมูลตัวอย่างสำเร็จ');
  Logger.log('👥 ผู้ใช้ตัวอย่าง reporter_vc, reporter_mt, ... รหัสผ่าน: ' + (sampleUsers.length ? samplePw : '(มีอยู่แล้ว ใช้รหัสเดิม)'));
  Logger.log('🏫 สถานศึกษา ' + schools.length + ' | 📋 รายงาน ' + sampleReports.length + ' | 💰 ความเสียหาย ' + damages.length +
             ' | 🗺️ จังหวัด ' + provinces.length + ' อำเภอ ' + districts.length);
  Logger.log('⚠️ อย่าลืมตั้ง ALLOW_SAMPLE_DATA_ = false กลับ');
}

/* ---------------- ปรับชื่อสังกัดของข้อมูลเดิม ----------------
   รันครั้งเดียวจาก editor: เปลี่ยน "สพม." เป็น "สพม.นธ" ในชีตรายงานและสถานะโรงเรียน
   ส่วน "สพป." แยกเป็นเขต 1/2/3 อัตโนมัติไม่ได้ ฟังก์ชันจะบอกจำนวนที่ต้องแก้เอง */
function migrateAffiliationNames() {
  assertOwner_();
  var MAP = { 'สพม.': 'สพม.นธ' };
  var report = [];
  [REPORT_SHEET_, 'สถานะโรงเรียน'].forEach(function (name) {
    var sh = getSheet_(name);
    var data = sh.getDataRange().getValues();
    var col = data[0].indexOf('affiliation');
    if (col === -1 || data.length < 2) return;
    var changed = 0, needManual = 0;
    var vals = data.slice(1).map(function (r) {
      var v = String(r[col] || '').trim();
      if (MAP[v]) { changed++; return [MAP[v]]; }
      if (v === 'สพป.') needManual++;
      return [r[col]];
    });
    if (changed) sh.getRange(2, col + 1, vals.length, 1).setValues(vals);
    report.push(name + ': เปลี่ยน ' + changed + ' แถว, "สพป." ที่ต้องเลือกเขตเอง ' + needManual + ' แถว');
  });
  Logger.log(report.join('\n'));
}

/* ---------------- Sheet helpers ---------------- */

function generateId_() {
  return Utilities.getUuid();
}

function getSheet_(name) {
  var sheet = getOrCreateSpreadsheet_().getSheetByName(name);
  if (!sheet) throw new Error('ไม่พบชีต "' + name + '" — รัน setup() จาก Apps Script editor');
  return sheet;
}

function getSheetData_(name) {
  var data = getSheet_(name).getDataRange().getValues();
  if (data.length <= 1) return [];
  var headers = data[0];
  var out = [];
  for (var r = 1; r < data.length; r++) {
    var row = data[r];
    if (row.every(function (c) { return c === '' || c === null; })) continue;   // ข้ามแถวว่าง
    var obj = {};
    headers.forEach(function (h, i) {
      if (!h) return;
      var val = row[i];
      // Sheets อ่าน date string กลับมาเป็น Date object → แปลงเป็น ISO string เสมอ (google.script.run ส่ง Date ไม่ได้)
      obj[h] = (val instanceof Date) ? val.toISOString() : val;
    });
    out.push(obj);
  }
  return out;
}

// อ่านเฉพาะคอลัมน์ที่ค้นหา (เดิมอ่านทั้งชีตทุกครั้ง)
function findRowIndex_(sheet, colIndex, value) {
  var last = sheet.getLastRow();
  if (last < 2) return -1;
  var col = sheet.getRange(2, colIndex + 1, last - 1, 1).getValues();
  var v = String(value);
  for (var i = 0; i < col.length; i++) {
    if (String(col[i][0]) === v) return i + 2;   // 1-based
  }
  return -1;
}


/* ##################################################################
   ส่วน: AuthService.gs
   ################################################################## */

/* ====================================================================
   AuthService.gs — Login / Logout / Session / User CRUD  (ปรับปรุง)
   ต้องมี helper เดิม: getSheet_, getSheetData_, findRowIndex_, hashPassword_
   ==================================================================== */

var SESSION_TTL_MS      = 24 * 60 * 60 * 1000; // อายุสูงสุดของ session (absolute)
var SESSION_IDLE_SEC    = 6 * 60 * 60;         // CacheService เก็บได้สูงสุด 6 ชม. ต่อครั้ง (ต่ออายุทุกครั้งที่ใช้งาน)
var PUBLIC_TTL_SEC      = 2 * 60 * 60;         // token สาธารณะ อายุสั้นกว่า
var MAX_LOGIN_FAIL      = 5;
var LOCKOUT_SEC         = 15 * 60;
var PW_MIN_LENGTH       = 8;
var PW_ITERATIONS       = 1000;                // ปรับตามความเร็วจริง
var ALLOWED_ROLES       = ['admin', 'province', 'district', 'school', 'reporter']; // ← แก้ให้ตรงระบบจริง
var USER_SHEET          = 'ผู้ใช้';

/* ---------------- Utilities ---------------- */

function cache_() { return CacheService.getScriptCache(); }

function newToken_() {
  return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
}

function bytesToHex_(bytes) {
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function safeEqual_(a, b) {               // เทียบแบบเวลาคงที่
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  var r = 0;
  for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function norm_(v) { return String(v == null ? '' : v).trim(); }
function normUser_(v) { return norm_(v).toLowerCase(); }
function isActive_(v) { return v === true || String(v).toLowerCase() === 'true'; }

// กัน formula injection เมื่อเขียนลงชีต (=, +, -, @)
function cell_(v) {
  var s = norm_(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

// ใช้ก่อน setValues ทุกครั้งที่ "อ่านแถวเดิมแล้วเขียนกลับ"
// getValues() คืนข้อความโดยตัด ' นำหน้าออก ถ้าเขียนกลับตรงๆ Sheets จะแปลงใหม่:
//   "0812345678" → 812345678 (เลข 0 หาย), "- ห้องเรียน" / "=..." → กลายเป็นสูตร
// จึงใส่ ' นำหน้าข้อความที่ Sheets จะตีความใหม่ (Date/number/boolean ไม่แตะ)
function protectCell_(v) {
  if (typeof v !== 'string' || v === '' || v.charAt(0) === "'") return v;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;   // วันที่ yyyy-MM-dd ให้ Sheets แปลงเป็นวันที่ตามเดิม
  if (/^[=+\-@]/.test(v) || /^[\d\s.,:\/\-]+$/.test(v)) return "'" + v;
  return v;
}
function protectRow_(row) { return row.map(protectCell_); }

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function readUsers_() {
  var sheet = getSheet_(USER_SHEET);
  var data = sheet.getDataRange().getValues();
  return { sheet: sheet, headers: data[0], rows: data.slice(1) };
}

function rowToObj_(headers, r) {
  var o = {};
  headers.forEach(function (h, j) { o[h] = r[j]; });
  return o;
}

/* ---------------- Password hashing (salt + iterations) ---------------- */
// รูปแบบที่เก็บ: v2$<salt>$<hash>   — hash เก่า (ไม่มี $) ยังตรวจได้และจะถูกอัปเกรดอัตโนมัติ

function hashPasswordV2_(password, salt) {
  salt = salt || newToken_().slice(0, 32);
  var h = Utilities.computeHmacSha256Signature(String(password), salt);
  for (var i = 1; i < PW_ITERATIONS; i++) {
    h = Utilities.computeHmacSha256Signature(h, Utilities.newBlob(salt).getBytes());
  }
  return 'v2$' + salt + '$' + bytesToHex_(h);
}

function verifyPassword_(password, stored) {
  stored = String(stored || '');
  if (stored.indexOf('v2$') === 0) {
    var salt = stored.split('$')[1];
    return { ok: safeEqual_(hashPasswordV2_(password, salt), stored), legacy: false };
  }
  return { ok: safeEqual_(hashPassword_(password), stored), legacy: true };
}

function validatePassword_(pw) {
  if (!pw || String(pw).length < PW_MIN_LENGTH) return 'รหัสผ่านต้องยาวอย่างน้อย ' + PW_MIN_LENGTH + ' ตัวอักษร';
  return null;
}

/* ---------------- Session version (ใช้เพิกถอน session ของผู้ใช้) ---------------- */

function getSessionVersion_(userId) {
  return Number(PropertiesService.getScriptProperties().getProperty('sv_' + userId) || 0);
}

function revokeUserSessions_(userId) {
  var p = PropertiesService.getScriptProperties();
  p.setProperty('sv_' + userId, String(getSessionVersion_(userId) + 1));
}

/* ---------------- Login / Logout ---------------- */

function login(username, password) {
  var uname = normUser_(username);
  var genericFail = { success: false, message: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' };
  if (!uname || !password) return genericFail;

  var failKey = 'fail_' + uname;
  var fails = Number(cache_().get(failKey) || 0);
  if (fails >= MAX_LOGIN_FAIL) {
    return { success: false, message: 'เข้าสู่ระบบผิดหลายครั้ง กรุณาลองใหม่ใน 15 นาที' };
  }

  var u = readUsers_();
  var pwIdx = u.headers.indexOf('password_hash');

  for (var i = 0; i < u.rows.length; i++) {
    var row = rowToObj_(u.headers, u.rows[i]);
    if (normUser_(row.username) !== uname) continue;

    var v = verifyPassword_(password, row.password_hash);
    if (!v.ok || !isActive_(row.active)) break;

    // อัปเกรด hash เก่าเป็น v2
    if (v.legacy && pwIdx !== -1) {
      u.sheet.getRange(i + 2, pwIdx + 1).setValue(hashPasswordV2_(password));
    }

    cache_().remove(failKey);
    var user = publicUser_(row);
    var token = newToken_();
    var session = {
      userId: user.id, username: user.username, fullname: user.fullname, role: user.role,
      province: user.province, district: user.district, school_id: user.school_id,
      sv: getSessionVersion_(user.id),
      expires: Date.now() + SESSION_TTL_MS
    };
    cache_().put('session_' + token, JSON.stringify(session), SESSION_IDLE_SEC);
    return { success: true, token: token, user: user };
  }

  cache_().put(failKey, String(fails + 1), LOCKOUT_SEC);
  return genericFail;
}

function logout(token) {
  if (token) cache_().remove('session_' + token);
  return { success: true };
}

function publicUser_(row) {
  return {
    id: row.id, username: row.username, fullname: row.fullname, role: row.role,
    province: row.province, district: row.district, school_id: row.school_id
  };
}

/* ---------------- Session validation ---------------- */

function validateSession_(token) {
  if (!token) return null;
  var key = 'session_' + token;
  var raw = cache_().get(key);
  if (!raw) return null;
  var s = JSON.parse(raw);

  if (Date.now() > s.expires) { cache_().remove(key); return null; }
  if (s.userId !== 'public' && s.sv !== getSessionVersion_(s.userId)) {
    cache_().remove(key);                    // ถูกเพิกถอน (เปลี่ยนรหัส/role/ลบผู้ใช้)
    return null;
  }

  // sliding renewal: ต่ออายุใน cache แต่ไม่เกิน absolute expiry
  var remainSec = Math.floor((s.expires - Date.now()) / 1000);
  var ttl = s.userId === 'public' ? PUBLIC_TTL_SEC : SESSION_IDLE_SEC;
  if (remainSec > 0) cache_().put(key, raw, Math.min(ttl, remainSec));
  return s;
}

function requireAuth_(token) {
  var s = validateSession_(token);
  if (!s) throw new Error('SESSION_EXPIRED');
  return s;
}

function requireRole_(token, roles) {
  var s = requireAuth_(token);
  if (roles.indexOf(s.role) === -1) throw new Error('ACCESS_DENIED');
  return s;
}

function checkSession(token) {
  var s = validateSession_(token);
  if (!s) return { valid: false };
  return {
    valid: true,
    user: {
      id: s.userId, username: s.username, fullname: s.fullname, role: s.role,
      province: s.province, district: s.district, school_id: s.school_id
    }
  };
}

/* ---------------- Public token (ไม่ต้องล็อกอิน) ---------------- */
// เก็บใน CacheService แทน ScriptProperties → ไม่กินโควตา 500KB และหมดอายุเอง

function getPublicToken() {
  if (!rateTake_('pub_tokens', 1, PUBLIC_TOKENS_PER_HOUR_)) {
    throw new Error('ระบบมีผู้ใช้งานจำนวนมาก กรุณาลองใหม่อีกครั้งในภายหลัง');
  }
  var token = newToken_();
  var pid = newToken_().slice(0, 16);   // แยกผู้ใช้ทั่วไปแต่ละคน (ใช้เป็นเจ้าของรายงานที่ส่ง)
  var user = {
    id: 'public', username: 'public', fullname: 'ผู้รายงาน (ทั่วไป)',
    role: 'reporter', province: '', district: '', school_id: '', pid: pid
  };
  var s = {
    userId: 'public', username: 'public', fullname: user.fullname, role: 'reporter',
    province: '', district: '', school_id: '', sv: 0, pid: pid,
    expires: Date.now() + PUBLIC_TTL_SEC * 1000
  };
  cache_().put('session_' + token, JSON.stringify(s), PUBLIC_TTL_SEC);
  return { token: token, user: user };
}

/* ---------------- User CRUD (admin only) ---------------- */

function getUsers(token) {
  requireRole_(token, ['admin']);
  return getSheetData_(USER_SHEET).map(function (u) {
    var o = {};
    Object.keys(u).forEach(function (k) { if (k !== 'password_hash') o[k] = u[k]; });
    return o;
  });
}

function addUser(token, userData) {
  requireRole_(token, ['admin']);
  userData = userData || {};
  var uname = normUser_(userData.username);
  if (!uname) return { success: false, message: 'กรุณาระบุชื่อผู้ใช้' };
  if (!norm_(userData.fullname)) return { success: false, message: 'กรุณาระบุชื่อ-นามสกุล' };
  if (ALLOWED_ROLES.indexOf(userData.role) === -1) return { success: false, message: 'บทบาทไม่ถูกต้อง' };
  var pwErr = validatePassword_(userData.password);
  if (pwErr) return { success: false, message: pwErr };

  return withLock_(function () {
    var u = readUsers_();
    var uIdx = u.headers.indexOf('username');
    for (var i = 0; i < u.rows.length; i++) {
      if (normUser_(u.rows[i][uIdx]) === uname) return { success: false, message: 'ชื่อผู้ใช้นี้มีอยู่แล้ว' };
    }

    var values = {
      id: Utilities.getUuid(),
      username: uname,
      password_hash: hashPasswordV2_(userData.password),
      fullname: cell_(userData.fullname),
      role: userData.role,
      province: cell_(userData.province),
      district: cell_(userData.district),
      school_id: cell_(userData.school_id),
      email: cell_(userData.email),
      active: 'true',
      created_at: new Date().toISOString()
    };
    // เรียงตาม header จริง ไม่ผูกกับลำดับคอลัมน์
    u.sheet.appendRow(u.headers.map(function (h) { return values[h] !== undefined ? values[h] : ''; }));
    return { success: true, id: values.id };
  });
}

function updateUser(token, userId, userData) {
  var admin = requireRole_(token, ['admin']);
  userData = userData || {};
  if (userData.role !== undefined && ALLOWED_ROLES.indexOf(userData.role) === -1) {
    return { success: false, message: 'บทบาทไม่ถูกต้อง' };
  }
  if (userData.password) {
    var pwErr = validatePassword_(userData.password);
    if (pwErr) return { success: false, message: pwErr };
  }
  if (userId === admin.userId && (userData.role && userData.role !== 'admin' || userData.active !== undefined && !isActive_(userData.active))) {
    return { success: false, message: 'ไม่สามารถลดสิทธิ์หรือปิดบัญชีของตนเองได้' };
  }

  return withLock_(function () {
    var sheet = getSheet_(USER_SHEET);
    var rowIdx = findRowIndex_(sheet, 0, userId);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบผู้ใช้' };

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var row = sheet.getRange(rowIdx, 1, 1, headers.length).getValues()[0];
    var EDITABLE = ['fullname', 'role', 'province', 'district', 'school_id', 'email', 'active'];

    headers.forEach(function (h, i) {
      if (EDITABLE.indexOf(h) === -1 || userData[h] === undefined) return;
      row[i] = h === 'active' ? String(isActive_(userData[h])) : (h === 'role' ? userData[h] : cell_(userData[h]));
    });
    if (userData.password) row[headers.indexOf('password_hash')] = hashPasswordV2_(userData.password);

    sheet.getRange(rowIdx, 1, 1, headers.length).setValues([protectRow_(row)]);
    revokeUserSessions_(userId);   // ให้ผู้ใช้ล็อกอินใหม่เพื่อรับสิทธิ์ล่าสุด
    return { success: true };
  });
}

function deleteUser(token, userId) {
  var admin = requireRole_(token, ['admin']);
  if (userId === admin.userId) return { success: false, message: 'ไม่สามารถลบบัญชีของตนเองได้' };

  return withLock_(function () {
    var sheet = getSheet_(USER_SHEET);
    var rowIdx = findRowIndex_(sheet, 0, userId);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบผู้ใช้' };
    sheet.deleteRow(rowIdx);       // พิจารณาเปลี่ยนเป็น soft delete (active=false) เพื่อเก็บประวัติ
    revokeUserSessions_(userId);
    return { success: true };
  });
}

function changePassword(token, oldPassword, newPassword) {
  var s = requireAuth_(token);
  if (s.userId === 'public') return { success: false, message: 'ไม่สามารถเปลี่ยนรหัสผ่านได้' };
  var pwErr = validatePassword_(newPassword);
  if (pwErr) return { success: false, message: pwErr };

  return withLock_(function () {
    var sheet = getSheet_(USER_SHEET);
    var rowIdx = findRowIndex_(sheet, 0, s.userId);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบผู้ใช้' };

    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var pwCol = headers.indexOf('password_hash') + 1;
    var stored = sheet.getRange(rowIdx, pwCol).getValue();
    if (!verifyPassword_(oldPassword, stored).ok) return { success: false, message: 'รหัสผ่านเดิมไม่ถูกต้อง' };

    sheet.getRange(rowIdx, pwCol).setValue(hashPasswordV2_(newPassword));
    revokeUserSessions_(s.userId);  // ออกจากระบบทุกเครื่อง

    // ออก session ใหม่ให้เครื่องปัจจุบันใช้ต่อได้
    cache_().remove('session_' + token);
    var newTok = newToken_();
    s.sv = getSessionVersion_(s.userId);
    cache_().put('session_' + newTok, JSON.stringify(s), SESSION_IDLE_SEC);
    return { success: true, token: newTok };
  });
}

/* ---------------- (ทางเลือก) ล้าง session เก่าที่ค้างใน ScriptProperties จากเวอร์ชันเดิม ----------------
   รันครั้งเดียวจาก editor หลัง deploy (มี assertOwner_ กันคนนอกเรียกจากหน้าเว็บ) */
function migrateCleanupOldSessions() {
  assertOwner_();   // Setup.gs: รันได้จาก editor โดยเจ้าของเท่านั้น
  var p = PropertiesService.getScriptProperties();
  Object.keys(p.getProperties()).forEach(function (k) {
    if (k.indexOf('session_') === 0) p.deleteProperty(k);
  });
}


/* ##################################################################
   ส่วน: AccessControl.gs
   ################################################################## */

/* ====================================================================
   AccessControl.gs — กฎสิทธิ์การเข้าถึงรายงาน (ใช้ร่วมกันทุก Service)
   ==================================================================== */

var REPORT_SHEET_     = 'รายงานน้ำท่วม';
var LOCKED_STATUSES_  = ['approved'];                     // แก้ไม่ได้ ยกเว้น admin
var WRITE_ROLES_      = ['admin', 'school', 'reporter'];  // province/district ดูอย่างเดียว ← ปรับตามนโยบาย

// รหัสผู้สร้างรายงาน: ผู้ใช้ทั่วไป (public) แยกกันด้วย pid ของ session
// ReportService ต้องบันทึก reporter_id = creatorId_(session) ตอนสร้างรายงาน
function creatorId_(s) {
  return s.userId === 'public' ? 'public:' + (s.pid || '') : String(s.userId);
}

function isOwner_(s, r) {
  var rid = norm_(r.reporter_id);
  if (!rid) return false;
  if (rid === creatorId_(s)) return true;
  // รองรับข้อมูลเก่าที่เก็บ username ไว้
  return s.userId !== 'public' && rid === norm_(s.username);
}

// ผู้ใช้คนนี้เห็นรายงานนี้ได้หรือไม่
function canSeeReport_(s, r) {
  switch (s.role) {
    case 'admin':    return true;
    case 'province': return !!s.province && norm_(r.province) === norm_(s.province);
    case 'district': return !!s.district &&
                            norm_(r.province) === norm_(s.province) &&
                            norm_(r.district) === norm_(s.district);
    case 'school':   return !!s.school_id && norm_(r.school_id) === norm_(s.school_id);
    case 'reporter': return isOwner_(s, r);
    default:         return false;
  }
}

function scopeReports_(s, reports) {
  return reports.filter(function (r) { return canSeeReport_(s, r); });
}

function getReport_(reportId) {
  var id = String(reportId);
  var rows = getSheetData_(REPORT_SHEET_);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].id) === id) return rows[i];
  }
  return null;
}

function assertReportAccess_(s, reportId, mode) {
  if (!reportId) throw new Error('INVALID_REPORT');
  var r = getReport_(reportId);
  if (!r) throw new Error('NOT_FOUND');
  if (!canSeeReport_(s, r)) throw new Error('ACCESS_DENIED');

  if (mode === 'write') {
    if (WRITE_ROLES_.indexOf(s.role) === -1) throw new Error('ACCESS_DENIED');
    if (s.role !== 'admin' && LOCKED_STATUSES_.indexOf(norm_(r.status)) !== -1) {
      throw new Error('REPORT_LOCKED');
    }
  }
  return r;
}


/* ##################################################################
   ส่วน: ReportService.gs
   ################################################################## */

/* ====================================================================
   ReportService.gs — Flood Report CRUD + Image Upload  (ปรับปรุง)
   ใช้: AuthService.gs (requireAuth_, requireRole_, withLock_, norm_, cell_, newToken_)
        AccessControl.gs (REPORT_SHEET_, creatorId_, canSeeReport_, getReport_, assertReportAccess_)
        DamageService.gs (listDamages_, deleteDamagesByReport_, toNum_, str_)
        DashboardService.gs (PUBLIC_DASHBOARD_, addNotification_)
   ==================================================================== */

var REPORT_TZ_                 = 'Asia/Bangkok';
var REPORT_STATUSES_           = ['pending', 'approved', 'rejected'];
var MAX_IMAGES_PER_REPORT_     = 20;
var MAX_IMAGE_BYTES_           = 5 * 1024 * 1024;
var ALLOWED_IMAGE_TYPES_       = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
var PUBLIC_REPORTS_PER_HOUR_   = 10;   // กันสแปม: ผู้ใช้ทั่วไป 1 คนส่งได้ไม่เกิน 10 รายงาน/ชม.
// pid ของผู้ใช้ทั่วไปขอใหม่ได้เรื่อยๆ จึงต้องมีเพดานรวมของ "ผู้ใช้ทั่วไปทั้งหมด" ด้วย (ผู้ที่ล็อกอินไม่ถูกจำกัด)
var PUBLIC_REPORTS_GLOBAL_PER_HOUR_ = 120;            // รายงานจากผู้ใช้ทั่วไปรวมกันต่อชั่วโมง ← ปรับตามขนาดพื้นที่
var PUBLIC_UPLOAD_MB_PER_HOUR_      = 300;            // ปริมาณรูปจากผู้ใช้ทั่วไปรวมกันต่อชั่วโมง (MB)
var PUBLIC_MAX_IMAGES_PER_REPORT_   = 5;              // ผู้ใช้ทั่วไปแนบรูปได้ไม่เกิน 5 รูป/รายงาน
var PUBLIC_TOKENS_PER_HOUR_         = 3000;           // จำนวน token ผู้ใช้ทั่วไปที่ออกได้ต่อชั่วโมง

// ตัวนับรายชั่วโมงใน CacheService (ใช้ lock กันนับพลาดเมื่อมีคนส่งพร้อมกัน) — คืน false ถ้าเกินเพดาน
function rateTake_(name, amount, limit) {
  var key = 'rl_' + name + '_' + Utilities.formatDate(new Date(), 'Asia/Bangkok', 'yyyyMMddHH');
  return withLock_(function () {
    var c = CacheService.getScriptCache();
    var n = Number(c.get(key) || 0);
    if (n + amount > limit) return false;
    c.put(key, String(n + amount), 3700);
    return true;
  });
}

var DATE_FIELDS_     = ['report_date', 'flood_start', 'flood_end'];

/* ---------- ประเภทหน่วยงานที่รายงาน ---------- */
// ค่าว่าง (ข้อมูลเดิมก่อน v7) ถือเป็น "โรงเรียน"
var PLACE_TYPES_          = ['โรงเรียน', 'วัด', 'มัสยิด', 'ศพด.'];
var DEFAULT_PLACE_TYPE_   = 'โรงเรียน';
var TEACHING_PLACE_TYPES_ = ['โรงเรียน', 'ศพด.'];   // ประเภทที่มี "สถานะการเรียนการสอน"

function placeTypeOf_(r) {
  var t = norm_(r && r.place_type);
  return PLACE_TYPES_.indexOf(t) > -1 ? t : DEFAULT_PLACE_TYPE_;
}
function hasTeaching_(r) { return TEACHING_PLACE_TYPES_.indexOf(placeTypeOf_(r)) > -1; }
function isReligious_(r) { var t = placeTypeOf_(r); return t === 'วัด' || t === 'มัสยิด'; }
// ข้อมูลส่วนบุคคล/ข้อมูลภายใน: ไม่ส่งให้คนที่ไม่ใช่เจ้าของรายงานหรือ admin
var PRIVATE_FIELDS_  = ['reporter_id', 'reporter_name', 'reporter_phone', 'approved_by', 'image_folder_id'];
var REQUIRED_REPORT_HEADERS_ = ['id', 'school_id', 'school_name', 'province', 'district', 'reporter_id',
  'reporter_name', 'report_date', 'status', 'image_folder_id', 'created_at'];

/* ====================== Helpers ====================== */

function ymd_(v) {
  if (v === '' || v == null) return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  var d = v instanceof Date ? v : new Date(v);
  return isNaN(d.getTime()) ? '' : Utilities.formatDate(d, REPORT_TZ_, 'yyyy-MM-dd');
}

// google.script.run ส่ง Date กลับไม่ได้ (ผลลัพธ์ทั้งก้อนจะเป็น null) → แปลงเป็น string ก่อนเสมอ
function serialize_(obj) {
  var o = {};
  Object.keys(obj).forEach(function (k) {
    var v = obj[k];
    o[k] = DATE_FIELDS_.indexOf(k) > -1 ? ymd_(v) : (v instanceof Date ? v.toISOString() : v);
  });
  return o;
}

// ใครอ่านรายงานได้: ตามกฎสิทธิ์ปกติ หรือผู้ใช้ทั่วไปเมื่อเปิดแดชบอร์ดสาธารณะ (เห็นแบบตัดข้อมูลส่วนบุคคล)
// ผู้ใช้ทั่วไปเห็นรายงานของคนอื่นเฉพาะที่ "อนุมัติแล้ว" (รายงานที่ตัวเองส่งเห็นได้ทุกสถานะ)
// กันไม่ให้รายงานปลอมที่ยังไม่ผ่านการตรวจขึ้นหน้าสาธารณะ
function isPublicVisible_(r) { return norm_(r.status) === 'approved'; }

function canReadReport_(s, r) {
  return canSeeReport_(s, r) || (s.userId === 'public' && PUBLIC_DASHBOARD_ && isPublicVisible_(r));
}

function reportToClient_(s, r) {
  var o = serialize_(r);
  o.place_type = placeTypeOf_(r);
  if (s.role !== 'admin') {
    if (!canSeeReport_(s, r)) PRIVATE_FIELDS_.forEach(function (k) { delete o[k]; });
    delete o.reporter_phone;      // เบอร์โทรให้ admin เท่านั้น
    delete o.image_folder_id;
  }
  return o;
}

function headersOf_(sheet) {
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
}

function assertHeaders_(headers, required, sheetName) {
  var missing = required.filter(function (h) { return headers.indexOf(h) === -1; });
  if (missing.length) throw new Error('ชีต ' + sheetName + ' ไม่มีคอลัมน์: ' + missing.join(', '));
}

function appendByHeaders_(sheet, values) {
  var headers = headersOf_(sheet);
  sheet.appendRow(headers.map(function (h) { return values[h] !== undefined ? values[h] : ''; }));
}

function findSchool_(schoolId) {
  if (!schoolId) return null;
  var id = String(schoolId);
  return getSheetData_('สถานศึกษา').filter(function (s) { return String(s.id) === id; })[0] || null;
}

/* ---------- รหัสสถานศึกษา ---------- */
// รองรับรหัส สพฐ. (10 หลัก), SMIS (8 หลัก) และรหัสของสังกัดอื่น: ตัวเลข/ตัวอักษร/ขีด ไม่เกิน 20 ตัว
function normSchoolCode_(v) {
  return norm_(v).replace(/^'/, '').replace(/\s+/g, '').replace(/[^0-9A-Za-z\-]/g, '').slice(0, 20);
}

function findSchoolByCode_(code) {
  code = normSchoolCode_(code);
  if (!code) return null;
  return getSheetData_('สถานศึกษา').filter(function (s) { return normSchoolCode_(s.school_code) === code; })[0] || null;
}

/* ---------- พิกัด ---------- */
// คืน {lat, lng} | {empty:true} | {error}
// ตรวจกรอบประเทศไทยด้วย เพื่อจับกรณีพิมพ์สลับละติจูด/ลองจิจูด
var TH_BOUNDS_ = { latMin: 5.0, latMax: 21.0, lngMin: 97.0, lngMax: 106.0 };

function parseCoords_(lat, lng) {
  lat = norm_(lat); lng = norm_(lng);
  if (!lat && !lng) return { empty: true };
  var la = parseFloat(lat), lo = parseFloat(lng);
  if (!isFinite(la) || !isFinite(lo)) return { error: 'กรุณากรอกละติจูดและลองจิจูดให้ครบเป็นตัวเลข' };
  var inTH = function (a, o) { return a >= TH_BOUNDS_.latMin && a <= TH_BOUNDS_.latMax && o >= TH_BOUNDS_.lngMin && o <= TH_BOUNDS_.lngMax; };
  if (!inTH(la, lo) && inTH(lo, la)) return { error: 'ดูเหมือนพิมพ์ละติจูดกับลองจิจูดสลับกัน (ละติจูดของไทยอยู่ราว 5–21 ลองจิจูดราว 97–106)' };
  if (Math.abs(la) > 90 || Math.abs(lo) > 180) return { error: 'พิกัดไม่ถูกต้อง' };
  if (la < TH_BOUNDS_.latMin || la > TH_BOUNDS_.latMax || lo < TH_BOUNDS_.lngMin || lo > TH_BOUNDS_.lngMax) {
    return { error: 'พิกัดอยู่นอกประเทศไทย ตรวจสอบว่าสลับละติจูดกับลองจิจูดหรือไม่ (ตัวอย่าง: ละติจูด 13.7563, ลองจิจูด 100.5018)' };
  }
  return { lat: Math.round(la * 1e6) / 1e6, lng: Math.round(lo * 1e6) / 1e6 };
}

// เติมข้อมูลโรงเรียนจากทะเบียน (ค้นด้วย school_id ก่อน แล้วค่อยรหัสสถานศึกษา)
function applySchool_(v) {
  var school = findSchool_(v.school_id) || findSchoolByCode_(v.school_code);
  // ใช้ทะเบียนเฉพาะเมื่อประเภทตรงกับที่ผู้กรอกเลือก (กันรหัสโรงเรียนที่ค้างในฟอร์มทำให้รายงานวัดกลายเป็นโรงเรียน)
  if (school && v.place_type !== undefined && placeTypeOf_(school) !== placeTypeOf_(v)) school = null;
  if (!school) {
    if (v.school_id !== undefined) v.school_id = '';
    return null;
  }
  v.school_id = String(school.id);
  v.school_name = str_(school.name, 200);
  v.province = str_(school.province, 100);
  v.district = str_(school.district, 100);
  var code = normSchoolCode_(school.school_code);
  if (code) v.school_code = "'" + code;
  v.place_type = placeTypeOf_(school);      // ประเภทตามทะเบียน
  return school;
}

function validDate_(v) {
  v = norm_(v);
  if (!v) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  var d = new Date(v + 'T00:00:00');
  return isNaN(d.getTime()) ? null : v;
}

/* ---------- ตรวจและทำความสะอาดข้อมูลรายงาน ---------- */
// partial = true (แก้ไข): รับเฉพาะฟิลด์ที่ส่งมา
function sanitizeReport_(data, partial) {
  data = data || {};
  var out = {}, err = null;
  function has(k) { return !partial || data[k] !== undefined; }

  var STR = { school_name: 200, province: 100, district: 100, flood_cause: 100, affiliation: 100,
              description: 2000, reporter_name: 100, village: 100, moo: 10, subdistrict: 100 };
  Object.keys(STR).forEach(function (k) { if (has(k)) out[k] = str_(data[k], STR[k]); });

  if (has('reporter_phone')) {
    var ph = norm_(data.reporter_phone).replace(/[^\d+\-\s]/g, '').slice(0, 20);
    out.reporter_phone = ph ? "'" + ph : '';           // เก็บเป็นข้อความ ไม่ให้เลข 0 นำหน้าหาย
  }

  var NUM = { water_level_cm: [0, 2000, true], flood_area_rai: [0, 1e6, false], affected_rooms: [0, 1e4, true],
              affected_students: [0, 1e6, true], affected_staff: [0, 1e5, true] };
  Object.keys(NUM).forEach(function (k) {
    if (!has(k)) return;
    var n = toNum_(data[k], NUM[k][0], NUM[k][1]);
    out[k] = NUM[k][2] ? Math.round(n) : Math.round(n * 100) / 100;
  });

  DATE_FIELDS_.forEach(function (k) {
    if (!has(k)) return;
    var v = validDate_(data[k]);
    if (v === null) err = 'รูปแบบวันที่ไม่ถูกต้อง';
    else out[k] = v;
  });
  if (out.flood_start && out.flood_end && out.flood_end < out.flood_start) err = 'วันสิ้นสุดน้ำท่วมต้องไม่ก่อนวันเริ่ม';
  var tomorrow = Utilities.formatDate(new Date(Date.now() + 864e5), REPORT_TZ_, 'yyyy-MM-dd');
  if (out.report_date && out.report_date > tomorrow) err = 'วันที่รายงานต้องไม่เป็นวันในอนาคต';

  if (has('school_id')) out.school_id = norm_(data.school_id).slice(0, 64);
  if (has('place_type')) {
    var pt = norm_(data.place_type) || DEFAULT_PLACE_TYPE_;
    if (PLACE_TYPES_.indexOf(pt) === -1) err = 'ประเภทหน่วยงานไม่ถูกต้อง';
    else out.place_type = pt;
  }
  if (has('teaching_status')) {
    var ts = norm_(data.teaching_status);
    if (ts && SCHOOL_STATUS_VALUES_.indexOf(ts) === -1 && WORSHIP_STATUS_VALUES_.indexOf(ts) === -1) err = 'สถานะไม่ถูกต้อง';
    else out.teaching_status = ts;
  }
  if (has('school_code')) {
    var code = normSchoolCode_(data.school_code);
    out.school_code = code ? "'" + code : '';        // เก็บเป็นข้อความ ไม่ให้เลข 0 นำหน้าหาย
  }
  if (has('lat') || has('lng')) {
    var c = parseCoords_(data.lat, data.lng);
    if (c.error) err = c.error;
    else if (c.empty) { out.lat = ''; out.lng = ''; }
    else { out.lat = c.lat; out.lng = c.lng; }
  }
  return { values: out, error: err };
}

/* ====================== Reports ====================== */

function getReports(token, filters) {
  var s = requireAuth_(token);
  var f = filters || {};
  var reports = getSheetData_(REPORT_SHEET_).filter(function (r) { return canReadReport_(s, r); });

  if (f.province) { var p = norm_(f.province); reports = reports.filter(function (r) { return norm_(r.province) === p; }); }
  if (f.district) { var d = norm_(f.district); reports = reports.filter(function (r) { return norm_(r.district) === d; }); }
  if (f.status)   { var st = norm_(f.status);  reports = reports.filter(function (r) { return norm_(r.status) === st; }); }
  if (f.affiliation) { var af = norm_(f.affiliation); reports = reports.filter(function (r) { return affOf_(r) === af; }); }
  if (f.place_type) { var pf = norm_(f.place_type); reports = reports.filter(function (r) { return placeTypeOf_(r) === pf; }); }

  // เทียบวันที่เป็น yyyy-MM-dd ตามเวลาไทย (เดิม new Date('2026-11-09') เป็นเวลา UTC → รายงานของวันแรกหลุดไป)
  var from = validDate_(f.dateFrom), to = validDate_(f.dateTo);
  if (from) reports = reports.filter(function (r) { var x = ymd_(r.report_date); return x && x >= from; });
  if (to)   reports = reports.filter(function (r) { var x = ymd_(r.report_date); return x && x <= to; });

  if (f.search) {
    var q = norm_(f.search).toLowerCase().slice(0, 100);
    reports = reports.filter(function (r) {
      return norm_(r.school_name).toLowerCase().indexOf(q) > -1 ||
             norm_(r.description).toLowerCase().indexOf(q) > -1;
    });
  }

  reports.sort(function (a, b) {
    var da = new Date(a.created_at || 0).getTime() || 0;
    var db = new Date(b.created_at || 0).getTime() || 0;
    return db - da;
  });

  return reports.map(function (r) { return reportToClient_(s, r); });
}

function getReport(token, reportId) {
  var s = requireAuth_(token);
  var r = getReport_(reportId);
  if (!r) return null;
  if (!canReadReport_(s, r)) throw new Error('ACCESS_DENIED');

  var o = reportToClient_(s, r);
  o.images = getReportImages_(r.image_folder_id);
  o.damages = listDamages_(reportId).map(serialize_);
  return o;
}

function createReport(token, data) {
  var s = requireAuth_(token);
  var isPublic = s.userId === 'public';

  if (isPublic) {
    var rlKey = 'rl_report_' + creatorId_(s);
    var c = CacheService.getScriptCache();
    var n = Number(c.get(rlKey) || 0);
    if (n >= PUBLIC_REPORTS_PER_HOUR_) return { success: false, message: 'ส่งรายงานบ่อยเกินไป กรุณาลองใหม่ภายหลัง' };
    if (!rateTake_('pub_reports', 1, PUBLIC_REPORTS_GLOBAL_PER_HOUR_)) {
      console.warn('public report limit reached');
      return { success: false, message: 'มีการส่งรายงานจากผู้ใช้ทั่วไปจำนวนมากในขณะนี้ กรุณาลองใหม่ภายหลัง หรือเข้าสู่ระบบเพื่อรายงาน' };
    }
    c.put(rlKey, String(n + 1), 3600);
  }

  var clean = sanitizeReport_(data, false);
  if (clean.error) return { success: false, message: clean.error };
  var v = clean.values;
  applySchool_(v);   // เติมจังหวัด/อำเภอจากทะเบียนก่อนตรวจ (เลือกแค่รหัสสถานศึกษาก็พอ)
  // สถานะต้องตรงกับประเภท: โรงเรียน 3 แบบ, ศพด. 2 แบบ, วัด/มัสยิด = ปฏิบัติศาสนกิจได้/ไม่ได้
  if (v.teaching_status && statusValuesFor_(v).indexOf(v.teaching_status) === -1) {
    return { success: false, message: 'สถานะไม่ถูกต้องสำหรับ' + placeTypeOf_(v) + ' (เลือกได้: ' + statusValuesFor_(v).join(' / ') + ')' };
  }
  var religious = isReligious_(v);
  if (!v.province) return { success: false, message: 'กรุณาระบุจังหวัด' };
  if ((isPublic || religious) && !v.reporter_name) return { success: false, message: 'กรุณาระบุชื่อผู้รายงาน' };
  if (religious && !v.school_name) return { success: false, message: 'กรุณาระบุชื่อ' + placeTypeOf_(v) };

  var sheet = getSheet_(REPORT_SHEET_);
  assertHeaders_(headersOf_(sheet), REQUIRED_REPORT_HEADERS_, REPORT_SHEET_);

  var reportId = Utilities.getUuid();
  var now = new Date().toISOString();
  v.id = reportId;
  // เดิมผู้ใช้ทั่วไปใช้ "ชื่อที่พิมพ์มา" เป็น reporter_id → ปลอมเป็นเจ้าของรายงานของคนอื่นได้
  v.reporter_id = creatorId_(s);
  // วัด/มัสยิด: ใช้ชื่อและเบอร์ที่กรอกในฟอร์มเสมอ (แม้ล็อกอินอยู่)
  v.reporter_name = (isPublic || religious) ? v.reporter_name : str_(s.fullname, 100);
  if (!isPublic && !religious) v.reporter_phone = '';
  v.report_date = v.report_date || Utilities.formatDate(new Date(), REPORT_TZ_, 'yyyy-MM-dd');
  v.image_folder_id = '';          // สร้างโฟลเดอร์เมื่อมีรูปจริงเท่านั้น (เดิมสร้างทุกรายงาน)
  v.status = 'pending';
  v.approved_by = '';
  v.approved_at = '';
  v.created_at = now;

  appendByHeaders_(sheet, v);
  bumpDashVersion_();

  addNotification_('new_report', 'รายงานใหม่จาก ' + (v.school_name || '-') + ' (' + v.province + ')',
                   'admin', v.province, reportId);
  return { success: true, reportId: reportId };
}

function updateReport(token, reportId, data) {
  var s = requireAuth_(token);
  assertReportAccess_(s, reportId, 'write');   // เจ้าของ/admin เท่านั้น และรายงานที่อนุมัติแล้วแก้ได้เฉพาะ admin

  var clean = sanitizeReport_(data, true);
  if (clean.error) return { success: false, message: clean.error };
  var v = clean.values;
  delete v.reporter_name; delete v.reporter_phone;   // ไม่ให้แก้ตัวตนผู้รายงานภายหลัง

  if (v.school_id !== undefined || v.school_code !== undefined) applySchool_(v);

  var resubmitted = false, province = '', schoolName = '';
  var result = withLock_(function () {
    var sheet = getSheet_(REPORT_SHEET_);
    var rowIdx = findRowIndex_(sheet, 0, reportId);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบรายงาน' };
    var headers = headersOf_(sheet);
    var row = sheet.getRange(rowIdx, 1, 1, headers.length).getValues()[0];

    var EDITABLE = ['report_date', 'flood_start', 'flood_end', 'water_level_cm', 'flood_area_rai',
      'affected_rooms', 'affected_students', 'affected_staff', 'flood_cause', 'affiliation', 'description',
      'school_id', 'school_name', 'province', 'district', 'school_code', 'lat', 'lng', 'teaching_status', 'place_type',
      'village', 'moo', 'subdistrict'];
    headers.forEach(function (h, i) {
      if (EDITABLE.indexOf(h) > -1 && v[h] !== undefined) row[i] = v[h];
    });
    var tIdx = headers.indexOf('teaching_status'), pIdx = headers.indexOf('place_type');
    if (tIdx > -1 && pIdx > -1) {
      var rowType = { place_type: row[pIdx] };
      if (v.teaching_status && statusValuesFor_(rowType).indexOf(v.teaching_status) === -1) {
        return { success: false, message: 'สถานะไม่ถูกต้องสำหรับ' + placeTypeOf_(rowType) + ' (เลือกได้: ' + statusValuesFor_(rowType).join(' / ') + ')' };
      }
      // เปลี่ยนประเภทแล้วค่าเดิมใช้ไม่ได้ → ล้าง (ค่าเดิม "เรียนออนไลน์" ของ ศพด. คงไว้ถ้าไม่ได้แก้)
      if (!statusOf_({ place_type: row[pIdx], teaching_status: row[tIdx] })) row[tIdx] = '';
    }

    // ผู้รายงานแก้รายงานที่ "ไม่อนุมัติ" → กลับเป็นรอตรวจอีกครั้ง
    var stIdx = headers.indexOf('status');
    if (s.role !== 'admin' && norm_(row[stIdx]) === 'rejected') {
      row[stIdx] = 'pending';
      var ab = headers.indexOf('approved_by'), at = headers.indexOf('approved_at');
      if (ab > -1) row[ab] = '';
      if (at > -1) row[at] = '';
      resubmitted = true;
    }
    province = norm_(row[headers.indexOf('province')]);
    schoolName = norm_(row[headers.indexOf('school_name')]);

    sheet.getRange(rowIdx, 1, 1, headers.length).setValues([protectRow_(row)]);
    bumpDashVersion_();
    return { success: true, resubmitted: resubmitted };
  });

  if (result.success && resubmitted) {
    addNotification_('resubmit', 'แก้ไขรายงานและส่งตรวจใหม่: ' + (schoolName || '-'), 'admin', province, reportId);
  }
  return result;
}

function deleteReport(token, reportId) {
  var res = deleteReports(token, [reportId]);
  if (res.success && !res.deleted) return { success: false, message: 'ไม่พบรายงาน' };
  return res;
}

// ลบหลายรายงานพร้อมกัน (admin เท่านั้น) — ลบรูปใน Drive (ย้ายไปถังขยะ), รายการความเสียหาย และการแจ้งเตือนที่อ้างถึงรายงานนั้นด้วย
var MAX_DELETE_PER_CALL_ = 200;
function deleteReports(token, ids) {
  requireRole_(token, ['admin']);
  var set = {}, n = 0;
  (Array.isArray(ids) ? ids : [ids]).forEach(function (x) {
    var k = norm_(x);
    if (k && !set[k]) { set[k] = true; n++; }
  });
  if (!n) return { success: false, message: 'ไม่ได้เลือกรายงาน' };
  if (n > MAX_DELETE_PER_CALL_) return { success: false, message: 'ลบได้ครั้งละไม่เกิน ' + MAX_DELETE_PER_CALL_ + ' รายงาน' };

  getSheetData_(REPORT_SHEET_).forEach(function (r) {
    if (set[String(r.id)] && r.image_folder_id) {
      try { DriveApp.getFolderById(String(r.image_folder_id)).setTrashed(true); } catch (e) { }
    }
  });
  deleteRowsWhere_(DAMAGE_SHEET_, 'report_id', set);
  try { deleteRowsWhere_(NOTIF_SHEET_, 'related_id', set); } catch (e) { }
  var deleted = deleteRowsWhere_(REPORT_SHEET_, 'id', set);
  bumpDashVersion_();
  return { success: true, deleted: deleted };
}

// ลบแถวที่ค่าในคอลัมน์ colName อยู่ใน set — ลบจากล่างขึ้นบน และรวมแถวติดกันเป็นช่วงเดียว (ไม่เขียนทับข้อมูลแถวอื่น)
function deleteRowsWhere_(sheetName, colName, set) {
  return withLock_(function () {
    var sheet = getSheet_(sheetName);
    var last = sheet.getLastRow();
    if (last < 2) return 0;
    var c = headersOf_(sheet).indexOf(colName);
    if (c === -1) return 0;
    var rows = [];
    sheet.getRange(2, c + 1, last - 1, 1).getValues().forEach(function (v, i) {
      if (set[String(v[0]).trim()]) rows.push(i + 2);
    });
    var i = rows.length - 1;
    while (i >= 0) {
      var end = rows[i], start = end;
      while (i > 0 && rows[i - 1] === start - 1) { start--; i--; }
      sheet.deleteRows(start, end - start + 1);
      i--;
    }
    return rows.length;
  });
}

function approveReport(token, reportId, status) {
  var s = requireRole_(token, ['admin']);
  if (REPORT_STATUSES_.indexOf(status) === -1) return { success: false, message: 'สถานะไม่ถูกต้อง' };

  var info = withLock_(function () {
    var sheet = getSheet_(REPORT_SHEET_);
    var rowIdx = findRowIndex_(sheet, 0, reportId);
    if (rowIdx === -1) return null;
    var headers = headersOf_(sheet);
    var row = sheet.getRange(rowIdx, 1, 1, headers.length).getValues()[0];
    row[headers.indexOf('status')] = status;
    var ab = headers.indexOf('approved_by'), at = headers.indexOf('approved_at');
    if (ab > -1) row[ab] = cell_(s.fullname);
    if (at > -1) row[at] = new Date().toISOString();
    sheet.getRange(rowIdx, 1, 1, headers.length).setValues([protectRow_(row)]);
    return { reporterId: norm_(row[headers.indexOf('reporter_id')]), schoolName: norm_(row[headers.indexOf('school_name')]) };
  });
  if (!info) return { success: false, message: 'ไม่พบรายงาน' };
  bumpDashVersion_();

  // เดิมแจ้งผู้รายงาน "ทุกคน" → ตอนนี้แจ้งเฉพาะเจ้าของรายงาน (ต้องมีคอลัมน์ target_user ในชีตแจ้งเตือน)
  if (info.reporterId && info.reporterId.indexOf('public:') !== 0 && status !== 'pending') {
    var statusText = status === 'approved' ? 'อนุมัติแล้ว' : 'ไม่อนุมัติ';
    addNotification_('status_change', 'รายงานจาก ' + (info.schoolName || '-') + ' ' + statusText,
                     'reporter', '', reportId, info.reporterId);
  }
  return { success: true };
}

/* ====================== Images ====================== */

function ensureReportFolder_(reportId) {
  return withLock_(function () {
    var sheet = getSheet_(REPORT_SHEET_);
    var rowIdx = findRowIndex_(sheet, 0, reportId);
    if (rowIdx === -1) throw new Error('NOT_FOUND');
    var headers = headersOf_(sheet);
    var col = headers.indexOf('image_folder_id') + 1;
    var folderId = norm_(sheet.getRange(rowIdx, col).getValue());
    if (folderId) {
      try { return DriveApp.getFolderById(folderId); } catch (e) { /* ถูกลบไปแล้ว → สร้างใหม่ */ }
    }
    var folder = getOrCreateDriveFolder_().createFolder(String(reportId));
    sheet.getRange(rowIdx, col).setValue(folder.getId());
    return folder;
  });
}

function safeFileName_(name, type) {
  var ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[type];
  var base = norm_(name).replace(/\.[^.]*$/, '').replace(/[^\w฀-๿\- ]/g, '_').slice(0, 80) || 'image';
  return base + ext;
}

function uploadImages(token, reportId, filesData) {
  var s = requireAuth_(token);
  var r = assertReportAccess_(s, reportId, 'write');   // เดิมใครก็อัปโหลดเข้ารายงานไหนก็ได้
  if (!Array.isArray(filesData) || !filesData.length) return { success: true, images: [] };

  var isPublic = s.userId === 'public';
  var maxImg = isPublic ? PUBLIC_MAX_IMAGES_PER_REPORT_ : MAX_IMAGES_PER_REPORT_;
  var existing = getReportImages_(r.image_folder_id).length;
  if (existing + filesData.length > maxImg) {
    return { success: false, message: 'รายงานหนึ่งแนบรูปได้ไม่เกิน ' + maxImg + ' รูป' };
  }

  // ตรวจทุกไฟล์ก่อน แล้วค่อยบันทึก (ไม่ให้บันทึกครึ่งๆ กลางๆ)
  var blobs = [];
  for (var i = 0; i < filesData.length; i++) {
    var f = filesData[i] || {};
    var type = norm_(f.type).toLowerCase();
    if (ALLOWED_IMAGE_TYPES_.indexOf(type) === -1) return { success: false, message: 'รองรับเฉพาะไฟล์ JPG, PNG, WEBP, GIF' };
    var bytes;
    try { bytes = Utilities.base64Decode(String(f.data || '')); } catch (e) { return { success: false, message: 'ไฟล์รูปเสียหาย' }; }
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES_) return { success: false, message: 'รูปต้องมีขนาดไม่เกิน 5MB' };
    blobs.push(Utilities.newBlob(bytes, type, safeFileName_(f.name, type)));
  }

  if (isPublic) {
    var totalMb = blobs.reduce(function (a, b) { return a + b.getBytes().length; }, 0) / 1048576;
    if (!rateTake_('pub_upload_mb', Math.ceil(totalMb), PUBLIC_UPLOAD_MB_PER_HOUR_)) {
      console.warn('public upload limit reached');
      return { success: false, message: 'มีการอัปโหลดรูปจำนวนมากในขณะนี้ บันทึกรายงานแล้วแต่ยังไม่ได้แนบรูป กรุณาลองแนบรูปใหม่ภายหลัง' };
    }
  }

  var folder = ensureReportFolder_(reportId);
  var urls = [], shareFailed = false;
  blobs.forEach(function (blob) {
    var driveFile = folder.createFile(blob);
    try {
      driveFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (e) { shareFailed = true; }   // บางองค์กร (Workspace) ห้ามแชร์สาธารณะ
    urls.push({
      name: driveFile.getName(),
      url: 'https://drive.google.com/thumbnail?id=' + driveFile.getId() + '&sz=w800',
      id: driveFile.getId()
    });
  });

  var res = { success: true, images: urls };
  if (shareFailed) res.message = 'บันทึกรูปแล้ว แต่ตั้งค่าแชร์ไม่สำเร็จ รูปอาจไม่แสดง';
  return res;
}

function deleteImage(token, reportId, fileId) {
  var s = requireAuth_(token);
  var r = assertReportAccess_(s, reportId, 'write');

  // เดิมลบไฟล์ "อะไรก็ได้" ใน Drive ของเจ้าของสคริปต์ด้วย id (รวมถึงไฟล์ฐานข้อมูลเอง)
  // ตอนนี้ต้องเป็นไฟล์ที่อยู่ในโฟลเดอร์รูปของรายงานนี้เท่านั้น
  var folderId = norm_(r.image_folder_id);
  if (!folderId || !fileId) return { success: false, message: 'ไม่พบรูปภาพ' };
  try {
    var file = DriveApp.getFileById(String(fileId));
    var parents = file.getParents(), inFolder = false;
    while (parents.hasNext()) { if (parents.next().getId() === folderId) { inFolder = true; break; } }
    if (!inFolder) throw new Error('ACCESS_DENIED');
    file.setTrashed(true);
    return { success: true };
  } catch (e) {
    if (e.message === 'ACCESS_DENIED') throw e;
    return { success: false, message: 'ไม่สามารถลบรูปได้' };
  }
}

function getReportImages_(folderId) {
  if (!folderId) return [];
  try {
    var files = DriveApp.getFolderById(String(folderId)).getFiles();
    var images = [];
    while (files.hasNext()) {
      var f = files.next();
      if (f.isTrashed() || String(f.getMimeType()).indexOf('image/') !== 0) continue;
      images.push({
        id: f.getId(),
        name: f.getName(),
        url: 'https://drive.google.com/thumbnail?id=' + f.getId() + '&sz=w800'
      });
    }
    return images;
  } catch (e) {
    return [];
  }
}

/* ====================== Schools ====================== */

var SCHOOL_PUBLIC_FIELDS_ = ['id', 'school_code', 'name', 'province', 'district', 'lat', 'lng', 'active', 'place_type'];

function getSchools(token) {
  var s = requireAuth_(token);
  var all = getSheetData_('สถานศึกษา').map(function (x) { var o = serialize_(x); o.place_type = placeTypeOf_(x); return o; });
  if (s.role === 'admin') return all;
  // คนทั่วไปไม่ต้องเห็นผู้ติดต่อ/ที่อยู่ และเห็นเฉพาะโรงเรียนที่เปิดใช้งาน
  return all.filter(function (x) { return String(x.active) !== 'false'; }).map(function (x) {
    var o = {};
    SCHOOL_PUBLIC_FIELDS_.forEach(function (k) { o[k] = x[k]; });
    return o;
  });
}

function sanitizeSchool_(data, partial) {
  data = data || {};
  var out = {};
  function has(k) { return !partial || data[k] !== undefined; }
  if (has('name')) out.name = str_(data.name, 200);
  if (has('province')) out.province = str_(data.province, 100);
  if (has('district')) out.district = str_(data.district, 100);
  if (has('address')) out.address = str_(data.address, 500);
  if (has('contact')) out.contact = str_(data.contact, 200);
  if (has('place_type')) {
    var pt = norm_(data.place_type) || DEFAULT_PLACE_TYPE_;
    if (PLACE_TYPES_.indexOf(pt) === -1) return { error: 'ประเภทหน่วยงานไม่ถูกต้อง' };
    out.place_type = pt;
  }
  // ไม่ได้ส่ง active มา = ใช้งาน (เดิมกลายเป็น 'false' แล้วโรงเรียนใหม่ถูกซ่อนจากรายการ)
  if (data.active !== undefined && data.active !== '') out.active = String(data.active === true || String(data.active) === 'true');
  if (has('school_code')) {
    var code = normSchoolCode_(data.school_code);
    out.school_code = code ? "'" + code : '';
  }
  if (has('lat') || has('lng')) {
    var c = parseCoords_(data.lat, data.lng);
    if (c.error) return { error: c.error };
    if (c.empty) { out.lat = ''; out.lng = ''; } else { out.lat = c.lat; out.lng = c.lng; }
  }
  return { values: out };
}

// รหัสสถานศึกษาต้องไม่ซ้ำกัน
function schoolCodeTaken_(code, exceptId) {
  code = normSchoolCode_(code);
  if (!code) return false;
  return getSheetData_('สถานศึกษา').some(function (s) {
    return normSchoolCode_(s.school_code) === code && String(s.id) !== String(exceptId || '');
  });
}

function addSchool(token, data) {
  requireRole_(token, ['admin']);
  var c = sanitizeSchool_(data, false);
  if (c.error) return { success: false, message: c.error };
  if (!c.values.name) return { success: false, message: 'กรุณาระบุชื่อหน่วยงาน' };
  return withLock_(function () {
    if (schoolCodeTaken_(c.values.school_code)) return { success: false, message: 'รหัสหน่วยงานนี้มีอยู่แล้ว' };
    c.values.id = Utilities.getUuid();
    c.values.active = c.values.active || 'true';
    appendByHeaders_(getSheet_('สถานศึกษา'), c.values);
    return { success: true, id: c.values.id };
  });
}

function updateSchool(token, schoolId, data) {
  requireRole_(token, ['admin']);
  var c = sanitizeSchool_(data, true);
  if (c.error) return { success: false, message: c.error };
  return withLock_(function () {
    if (c.values.school_code !== undefined && schoolCodeTaken_(c.values.school_code, schoolId)) {
      return { success: false, message: 'รหัสหน่วยงานนี้ถูกใช้กับหน่วยงานอื่นแล้ว' };
    }
    var sheet = getSheet_('สถานศึกษา');
    var rowIdx = findRowIndex_(sheet, 0, schoolId);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบหน่วยงาน' };
    var headers = headersOf_(sheet);
    var row = sheet.getRange(rowIdx, 1, 1, headers.length).getValues()[0];
    headers.forEach(function (h, i) { if (h !== 'id' && c.values[h] !== undefined) row[i] = c.values[h]; });
    sheet.getRange(rowIdx, 1, 1, headers.length).setValues([protectRow_(row)]);
    return { success: true };
  });
}

function deleteSchool(token, schoolId) {
  requireRole_(token, ['admin']);
  return withLock_(function () {
    var sheet = getSheet_('สถานศึกษา');
    var rowIdx = findRowIndex_(sheet, 0, schoolId);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบหน่วยงาน' };
    sheet.deleteRow(rowIdx);
    return { success: true };
  });
}

/* ====================== Province / District ====================== */

function getProvinces(token) {
  requireAuth_(token);
  return getSheetData_('จังหวัด').map(serialize_);
}

function addProvince(token, data) {
  requireRole_(token, ['admin']);
  var name = str_((data || {}).name, 100);
  if (!name) return { success: false, message: 'กรุณาระบุชื่อจังหวัด' };
  return withLock_(function () {
    var exists = getSheetData_('จังหวัด').some(function (p) { return norm_(p.name) === norm_(name); });
    if (exists) return { success: false, message: 'มีจังหวัดนี้อยู่แล้ว' };
    appendByHeaders_(getSheet_('จังหวัด'), { id: Utilities.getUuid(), name: name, region: str_(data.region, 50) });
    return { success: true };
  });
}

function updateProvince(token, id, data) {
  requireRole_(token, ['admin']);
  data = data || {};
  return withLock_(function () {
    var sheet = getSheet_('จังหวัด');
    var rowIdx = findRowIndex_(sheet, 0, id);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบจังหวัด' };
    var headers = headersOf_(sheet);
    var row = sheet.getRange(rowIdx, 1, 1, headers.length).getValues()[0];
    if (data.name !== undefined && headers.indexOf('name') > -1) row[headers.indexOf('name')] = str_(data.name, 100);
    if (data.region !== undefined && headers.indexOf('region') > -1) row[headers.indexOf('region')] = str_(data.region, 50);
    sheet.getRange(rowIdx, 1, 1, headers.length).setValues([protectRow_(row)]);
    return { success: true };
  });
}

function deleteProvince(token, id) {
  requireRole_(token, ['admin']);
  var hasDistricts = getSheetData_('อำเภอ').some(function (d) { return String(d.province_id) === String(id); });
  if (hasDistricts) return { success: false, message: 'ลบไม่ได้ เพราะยังมีอำเภอในจังหวัดนี้ กรุณาลบอำเภอก่อน' };
  return withLock_(function () {
    var sheet = getSheet_('จังหวัด');
    var rowIdx = findRowIndex_(sheet, 0, id);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบจังหวัด' };
    sheet.deleteRow(rowIdx);
    return { success: true };
  });
}

function getDistricts(token, provinceId) {
  requireAuth_(token);
  var all = getSheetData_('อำเภอ').map(serialize_);
  if (provinceId) return all.filter(function (d) { return String(d.province_id) === String(provinceId); });
  return all;
}

function addDistrict(token, data) {
  requireRole_(token, ['admin']);
  data = data || {};
  var name = str_(data.name, 100);
  if (!name || !data.province_id) return { success: false, message: 'ข้อมูลไม่ครบ' };
  return withLock_(function () {
    var dup = getSheetData_('อำเภอ').some(function (d) {
      return String(d.province_id) === String(data.province_id) && norm_(d.name) === norm_(name);
    });
    if (dup) return { success: false, message: 'มีอำเภอนี้อยู่แล้ว' };
    appendByHeaders_(getSheet_('อำเภอ'), { id: Utilities.getUuid(), province_id: String(data.province_id), name: name });
    return { success: true };
  });
}

function updateDistrict(token, id, data) {
  requireRole_(token, ['admin']);
  data = data || {};
  return withLock_(function () {
    var sheet = getSheet_('อำเภอ');
    var rowIdx = findRowIndex_(sheet, 0, id);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบอำเภอ' };
    var headers = headersOf_(sheet);
    var row = sheet.getRange(rowIdx, 1, 1, headers.length).getValues()[0];
    if (data.province_id !== undefined && headers.indexOf('province_id') > -1) row[headers.indexOf('province_id')] = String(data.province_id);
    if (data.name !== undefined && headers.indexOf('name') > -1) row[headers.indexOf('name')] = str_(data.name, 100);
    sheet.getRange(rowIdx, 1, 1, headers.length).setValues([protectRow_(row)]);
    return { success: true };
  });
}

function deleteDistrict(token, id) {
  requireRole_(token, ['admin']);
  return withLock_(function () {
    var sheet = getSheet_('อำเภอ');
    var rowIdx = findRowIndex_(sheet, 0, id);
    if (rowIdx === -1) return { success: false, message: 'ไม่พบอำเภอ' };
    sheet.deleteRow(rowIdx);
    return { success: true };
  });
}

/* ====================== Settings ====================== */

function getSettings(token) {
  requireRole_(token, ['admin']);
  return getSheetData_('ตั้งค่า').map(serialize_);
}

function saveSetting(token, key, value) {
  requireRole_(token, ['admin']);
  var k = norm_(key).slice(0, 100);
  if (!k) return { success: false, message: 'ไม่ระบุชื่อการตั้งค่า' };
  return withLock_(function () {
    var sheet = getSheet_('ตั้งค่า');
    var rowIdx = findRowIndex_(sheet, 0, k);
    if (rowIdx > -1) sheet.getRange(rowIdx, 2).setValue(cell_(value));
    else sheet.appendRow([k, cell_(value)]);
    return { success: true };
  });
}


/* ##################################################################
   ส่วน: DamageService.gs
   ################################################################## */

/* ====================================================================
   DamageService.gs — Damage Assessment CRUD  (ปรับปรุง)
   ใช้ helper จาก AuthService.gs (requireAuth_, withLock_, cell_, norm_) และ AccessControl.gs
   ==================================================================== */

var DAMAGE_SHEET_      = 'ความเสียหาย';
var MAX_DAMAGE_ITEMS_  = 200;
// กฎสิทธิ์ (assertReportAccess_, creatorId_, REPORT_SHEET_ ฯลฯ) ย้ายไปอยู่ใน AccessControl.gs

/* ---------------- Validation ---------------- */

function toNum_(v, min, max) {
  var n = parseFloat(String(v == null ? '' : v).replace(/,/g, ''));
  if (!isFinite(n)) n = 0;
  return Math.min(Math.max(n, min), max);
}

function str_(v, maxLen) { return cell_(norm_(v).slice(0, maxLen)); }

function round2_(n) { return Math.round(n * 100) / 100; }

function sanitizeItems_(items) {
  if (!Array.isArray(items)) return { error: 'รูปแบบข้อมูลไม่ถูกต้อง' };
  if (items.length > MAX_DAMAGE_ITEMS_) return { error: 'บันทึกได้สูงสุด ' + MAX_DAMAGE_ITEMS_ + ' รายการ' };

  var out = [];
  for (var i = 0; i < items.length; i++) {
    var it = items[i] || {};
    var name = str_(it.item_name, 200);
    if (!name) continue;                       // ข้ามแถวว่างจากฟอร์ม
    var qty = toNum_(it.quantity, 0, 1e6);
    var price = toNum_(it.unit_price, 0, 1e9);
    out.push({
      damage_type: str_(it.damage_type, 100),
      item_name: name,
      quantity: qty,
      unit: str_(it.unit, 50),
      unit_price: price,
      total_price: round2_(qty * price),       // คำนวณฝั่ง server เสมอ
      note: str_(it.note, 500)
    });
  }
  return { items: out };
}

/* ---------------- Internal read ---------------- */

function listDamages_(reportId) {
  var id = String(reportId);
  return getSheetData_(DAMAGE_SHEET_).filter(function (d) {
    return String(d.report_id) === id;          // เดิมใช้ === ตรงๆ พลาดเมื่อชีตคืนค่าเป็นตัวเลข
  });
}

/* ---------------- Public API ---------------- */

function getDamages(token, reportId) {
  var s = requireAuth_(token);
  assertReportAccess_(s, reportId, 'read');
  return listDamages_(reportId);
}

function saveDamages(token, reportId, items) {
  var s = requireAuth_(token);
  assertReportAccess_(s, reportId, 'write');

  var clean = sanitizeItems_(items);
  if (clean.error) return { success: false, message: clean.error };

  return withLock_(function () {
    var sheet = getSheet_(DAMAGE_SHEET_);
    var data = sheet.getDataRange().getValues();
    var headers = data[0];
    var ridIdx = headers.indexOf('report_id');
    if (ridIdx === -1) throw new Error('ชีตความเสียหายไม่มีคอลัมน์ report_id');

    var id = String(reportId);
    var keep = data.slice(1).filter(function (r) { return String(r[ridIdx]) !== id; });

    var now = new Date().toISOString();
    var fresh = clean.items.map(function (it) {
      var v = {
        id: Utilities.getUuid(), report_id: id,
        damage_type: it.damage_type, item_name: it.item_name,
        quantity: it.quantity, unit: it.unit,
        unit_price: it.unit_price, total_price: it.total_price,
        note: it.note, updated_by: creatorId_(s), updated_at: now
      };
      return headers.map(function (h) { return v[h] !== undefined ? v[h] : ''; });
    });

    // เขียนทั้งชีตครั้งเดียวแทนการ deleteRow/appendRow ทีละแถว (เร็วกว่าและไม่ค้างครึ่งทาง)
    var all = keep.concat(fresh);
    var lastRow = sheet.getLastRow();
    if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, headers.length).clearContent();
    if (all.length) sheet.getRange(2, 1, all.length, headers.length).setValues(all.map(protectRow_));
    bumpDashVersion_();

    return {
      success: true,
      count: fresh.length,
      total: round2_(clean.items.reduce(function (a, it) { return a + it.total_price; }, 0))
    };
  });
}

// ใช้ตอนลบรายงาน (ReportService.deleteReport) — ลบทุกแถวของรายงานนี้ในการเขียนครั้งเดียว
function deleteDamagesByReport_(reportId) {
  return withLock_(function () {
    var sheet = getSheet_(DAMAGE_SHEET_);
    var data = sheet.getDataRange().getValues();
    var headers = data[0];
    var ridIdx = headers.indexOf('report_id');
    if (ridIdx === -1) return 0;
    var id = String(reportId);
    var keep = data.slice(1).filter(function (r) { return String(r[ridIdx]) !== id; });
    var removed = data.length - 1 - keep.length;
    if (!removed) return 0;
    var lastRow = sheet.getLastRow();
    if (lastRow > 1) sheet.getRange(2, 1, lastRow - 1, headers.length).clearContent();
    if (keep.length) sheet.getRange(2, 1, keep.length, headers.length).setValues(keep.map(protectRow_));
    return removed;
  });
}

function getDamagesSummary(token, reportId) {
  var s = requireAuth_(token);
  assertReportAccess_(s, reportId, 'read');

  var total = 0, byType = {};
  var damages = listDamages_(reportId);
  damages.forEach(function (d) {
    var t = parseFloat(d.total_price) || 0;
    total += t;
    var type = norm_(d.damage_type) || 'อื่นๆ';
    byType[type] = round2_((byType[type] || 0) + t);
  });
  return { total: round2_(total), byType: byType, count: damages.length };
}


/* ##################################################################
   ส่วน: StatusService.gs
   ################################################################## */

/* ====================================================================
   StatusService.gs — สถานะโรงเรียน (ดูอย่างเดียว)
   สถานะของแต่ละโรงเรียนมาจาก "สถานะการเรียนการสอน" ในรายงานล่าสุดที่ส่งผ่านเมนูสร้างรายงาน
   ไม่มีการเลือก/บันทึกสถานะจากเมนูนี้
   ใช้: AuthService.gs (requireAuth_, norm_), AccessControl.gs (REPORT_SHEET_, scopeReports_),
        ReportService.gs (REPORT_TZ_, ymd_, normSchoolCode_), DashboardService.gs (PUBLIC_DASHBOARD_)
   ==================================================================== */

var SCHOOL_STATUS_VALUES_ = ['เรียนปกติ', 'หยุดทำการสอน', 'เรียนออนไลน์'];
// วัด/มัสยิด: สถานะการปฏิบัติศาสนกิจ (เก็บในคอลัมน์ teaching_status เดียวกัน)
var WORSHIP_STATUS_VALUES_ = ['สามารถปฏิบัติศาสนกิจได้', 'ไม่สามารถปฏิบัติศาสนกิจได้'];

// ค่าสถานะที่ใช้ได้ตามประเภทหน่วยงาน
function statusValuesFor_(r) {
  var t = placeTypeOf_(r);
  if (t === 'วัด' || t === 'มัสยิด') return WORSHIP_STATUS_VALUES_;
  if (t === 'ศพด.') return ['เรียนปกติ', 'หยุดทำการสอน'];
  return SCHOOL_STATUS_VALUES_;
}
// สถานะของรายงาน ถ้าไม่ตรงกับประเภท คืน ''
function statusOf_(r) {
  var v = norm_(r && r.teaching_status);
  if (v === 'เรียนออนไลน์' && placeTypeOf_(r) === 'ศพด.') return v;   // ข้อมูลเดิมของ ศพด. แสดงตามจริง
  return statusValuesFor_(r).indexOf(v) > -1 ? v : '';
}

// แปลง date เป็น yyyy-MM-dd ตามเวลาไทย
function normDateTH_(d) {
  if (!d) return '';
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  var dt = (d instanceof Date) ? d : new Date(d);
  if (isNaN(dt.getTime())) return '';
  return Utilities.formatDate(dt, REPORT_TZ_, 'yyyy-MM-dd');
}

/* กระดานสถานะ: ทุกโรงเรียนในทะเบียน + สถานะจากรายงานล่าสุด ณ วันที่เลือก
   - ใช้รายงานที่ report_date <= วันที่เลือก (ค่าเริ่มต้น = วันนี้) และไม่นับรายงานที่ "ไม่อนุมัติ"
   - ถ้ามีหลายรายงาน ใช้รายงานที่วันที่รายงานล่าสุด (เท่ากันใช้ที่ส่งทีหลัง) */
// สถานะของวัด/มัสยิด: ไม่มีการเรียนการสอน → ใช้ระดับน้ำจากรายงานล่าสุด
var FLOOD_STATUS_VALUES_ = ['ท่วมหนัก', 'ท่วมปานกลาง', 'ท่วมเล็กน้อย', 'ไม่มีน้ำท่วม'];
function floodStatusOf_(cm) {
  cm = parseFloat(cm) || 0;
  if (cm >= SEVERE_CM_) return 'ท่วมหนัก';
  if (cm >= RISK_CM_) return 'ท่วมปานกลาง';
  if (cm > 0) return 'ท่วมเล็กน้อย';
  return 'ไม่มีน้ำท่วม';
}

// placeType: โรงเรียน (ค่าเริ่มต้น) / วัด / มัสยิด / ศพด.
function getSchoolStatusBoard(token, date, province, placeType) {
  var s = requireAuth_(token);
  var pt = PLACE_TYPES_.indexOf(norm_(placeType)) > -1 ? norm_(placeType) : DEFAULT_PLACE_TYPE_;
  var teachingType = TEACHING_PLACE_TYPES_.indexOf(pt) > -1;
  var d = normDateTH_(String(date || '').substring(0, 10)) || Utilities.formatDate(new Date(), REPORT_TZ_, 'yyyy-MM-dd');
  var p = norm_(province);

  var all = getSheetData_(REPORT_SHEET_);
  var reports = s.role === 'admin' && s.userId !== 'public' ? all
              : (s.userId === 'public' && PUBLIC_DASHBOARD_) ? all.filter(function (r) { return isPublicVisible_(r) || isOwner_(s, r); })
              : scopeReports_(s, all);
  reports = reports.filter(function (r) {
    var rd = ymd_(r.report_date);
    return rd && rd <= d && norm_(r.status) !== 'rejected' && (!p || norm_(r.province) === p) && placeTypeOf_(r) === pt;
  });

  // แสดงเฉพาะประเภทที่เลือก (ทะเบียน + รายงานที่พิมพ์ชื่อเอง)
  var schools = getSheetData_('สถานศึกษา').filter(function (x) {
    return String(x.active) !== 'false' && (!p || norm_(x.province) === p) && placeTypeOf_(x) === pt;
  });
  var byId = {}, byCode = {}, byName = {};
  schools.forEach(function (sc) {
    byId[String(sc.id)] = sc;
    var c = normSchoolCode_(sc.school_code); if (c) byCode[c] = sc;
    byName[norm_(sc.name).toLowerCase()] = sc;
  });

  // รายงานล่าสุดของแต่ละโรงเรียน
  var latest = {};
  function newer(a, b) {
    var da = ymd_(a.report_date), db = ymd_(b.report_date);
    if (da !== db) return da > db;
    return String(a.created_at || '') > String(b.created_at || '');
  }
  reports.forEach(function (r) {
    var sc = byId[String(r.school_id)] || byCode[normSchoolCode_(r.school_code)] || byName[norm_(r.school_name).toLowerCase()];
    var key = sc ? 'sc:' + sc.id : 'nm:' + norm_(r.school_name).toLowerCase();
    if (!norm_(r.school_name) && !sc) return;
    if (!latest[key] || newer(r, latest[key].r)) latest[key] = { r: r, sc: sc };
  });

  function item(sc, r) {
    return {
      school_id: sc ? String(sc.id) : '',
      place_type: placeTypeOf_(sc || r),
      school_code: normSchoolCode_(sc ? sc.school_code : (r && r.school_code)),
      name: sc ? norm_(sc.name) : norm_(r.school_name),
      province: sc ? norm_(sc.province) : norm_(r.province),
      district: sc ? norm_(sc.district) : norm_(r.district),
      status: !r ? '' : (teachingType
        ? (SCHOOL_STATUS_VALUES_.indexOf(norm_(r.teaching_status)) > -1 ? norm_(r.teaching_status) : '')
        : (WORSHIP_STATUS_VALUES_.indexOf(norm_(r.teaching_status)) > -1 ? norm_(r.teaching_status) : '')),
      flood_level: r ? floodStatusOf_(r.water_level_cm) : '',
      affected: r ? (parseInt(r.affected_students, 10) || 0) : 0,
      village: r ? norm_(r.village) : '',
      moo: r ? norm_(r.moo) : '',
      subdistrict: r ? norm_(r.subdistrict) : '',
      has_report: !!r,
      report_id: r ? String(r.id) : '',
      report_date: r ? ymd_(r.report_date) : '',
      report_status: r ? norm_(r.status) : '',
      water_level_cm: r ? (parseFloat(r.water_level_cm) || 0) : 0,
      mine: !!(s.school_id && sc && String(sc.id) === String(s.school_id))
    };
  }

  var items = schools.map(function (sc) { var L = latest['sc:' + sc.id]; return item(sc, L ? L.r : null); });
  // รายงานของโรงเรียนที่ไม่อยู่ในทะเบียน (พิมพ์ชื่อเอง) — แสดงด้วย ไม่ให้หาย
  Object.keys(latest).forEach(function (k) { if (k.indexOf('nm:') === 0) items.push(item(null, latest[k].r)); });

  items.sort(function (a, b) {
    if (a.mine !== b.mine) return a.mine ? -1 : 1;
    return (a.district + a.name).localeCompare(b.district + b.name, 'th');
  });

  var sum = { place_type: pt, schools: items.length, reported: 0, open: 0, closed: 0, online: 0, none: 0 };

  // ผลรวมจากรายงาน: นับจากรายงานล่าสุดของแต่ละหน่วยงาน (ไม่นับซ้ำเมื่อหน่วยงานเดียวรายงานหลายครั้ง)
  var latestIds = {};
  Object.keys(latest).forEach(function (k) { latestIds[String(latest[k].r.id)] = true; });
  var dmgById = {};
  getSheetData_(DAMAGE_SHEET_).forEach(function (dm) {
    var rid = String(dm.report_id);
    if (latestIds[rid]) dmgById[rid] = (dmgById[rid] || 0) + (parseFloat(dm.total_price) || 0);
  });
  var tot = { reports: reports.length, places: 0, affected: 0, staff: 0, rooms: 0, area_rai: 0, damage: 0, max_water_cm: 0, severe: 0, pending: 0 };
  Object.keys(latest).forEach(function (k) {
    var r = latest[k].r;
    tot.places++;
    tot.affected += parseInt(r.affected_students, 10) || 0;
    tot.staff += parseInt(r.affected_staff, 10) || 0;
    tot.rooms += parseInt(r.affected_rooms, 10) || 0;
    tot.area_rai += parseFloat(r.flood_area_rai) || 0;
    tot.damage += dmgById[String(r.id)] || 0;
    var w = parseFloat(r.water_level_cm) || 0;
    if (w > tot.max_water_cm) tot.max_water_cm = w;
    if (w >= SEVERE_CM_) tot.severe++;
    if (norm_(r.status) === 'pending') tot.pending++;
  });
  tot.area_rai = Math.round(tot.area_rai * 100) / 100;
  tot.damage = Math.round(tot.damage * 100) / 100;
  sum.totals = tot;
  items.forEach(function (x) {
    if (x.status === 'เรียนปกติ') sum.open++;
    else if (x.status === 'หยุดทำการสอน') sum.closed++;
    else if (x.status === 'เรียนออนไลน์') sum.online++;
    else sum.none++;
    if (x.has_report) sum.reported++;
  });
  return { date: d, place_type: pt, items: items, summary: sum };
}


/* ##################################################################
   ส่วน: DashboardService.gs
   ################################################################## */

/* ====================================================================
   DashboardService.gs — Stats, Map, Charts, Notifications  (ปรับปรุง)
   ใช้: AccessControl.gs (scopeReports_, REPORT_SHEET_), AuthService.gs (requireAuth_, withLock_, norm_, cell_)
   ==================================================================== */

var DAMAGE_SHEET_NAME_ = 'ความเสียหาย';
var SCHOOL_SHEET_      = 'สถานศึกษา';
var NOTIF_SHEET_       = 'การแจ้งเตือน';
var SEVERE_CM_         = 60;
var RISK_CM_           = 30;
var DASH_CACHE_SEC_    = 60;     // แคชผลแดชบอร์ด 60 วินาที ลดการอ่านชีตซ้ำ
var STATUSES_          = ['pending', 'approved', 'rejected'];

// true = ผู้ใช้ทั่วไป (ไม่ล็อกอิน) เห็นภาพรวมทั้งระบบได้ (พฤติกรรมเดิม: หน้าแรกของประชาชนคือแดชบอร์ด)
// false = ผู้ใช้ทั่วไปเห็นเฉพาะรายงานที่ตัวเองส่ง
// ข้อมูลแดชบอร์ดไม่มีชื่อ/เบอร์ผู้รายงาน แต่มีชื่อโรงเรียนและมูลค่าความเสียหายรายโรงเรียน
var PUBLIC_DASHBOARD_  = true;

/* ---------------- Helpers ---------------- */

function num_(v) { var n = parseFloat(v); return isFinite(n) ? n : 0; }
function r2_(n) { return Math.round(n * 100) / 100; }

function severityOf_(cm) {
  cm = num_(cm);
  return cm >= SEVERE_CM_ ? 'severe' : (cm >= RISK_CM_ ? 'risk' : 'normal');
}

// สังกัดของรายงาน (ว่าง = "ไม่ระบุ")
var NO_AFFILIATION_ = 'ไม่ระบุ';
function affOf_(r) { return norm_(r.affiliation) || NO_AFFILIATION_; }

// คืนรายงานที่ผู้ใช้มีสิทธิ์เห็น + กรองจังหวัด/สังกัด (ถ้าเลือก)
function dashboardReports_(s, province, affiliation) {
  var reports = getSheetData_(REPORT_SHEET_);
  var isPublicView = s.userId === 'public' && PUBLIC_DASHBOARD_;
  reports = isPublicView ? reports.filter(isPublicVisible_) : scopeReports_(s, reports);

  // ผู้ใช้ระดับจังหวัด/อำเภอ/โรงเรียนถูกล็อกขอบเขตแล้ว ค่า province จาก client ใช้กรองเพิ่มได้อย่างเดียว
  var p = norm_(province);
  if (p) reports = reports.filter(function (r) { return norm_(r.province) === p; });
  var a = norm_(affiliation);
  if (a) reports = reports.filter(function (r) { return affOf_(r) === a; });
  return reports;
}

// คีย์แคช: จังหวัด + สังกัด
function dashKey_(province, affiliation) { return norm_(province) + '|aff=' + norm_(affiliation); }

function damageByReport_(reports) {
  var ids = {};
  reports.forEach(function (r) { ids[String(r.id)] = true; });
  var byId = {}, byType = {}, total = 0;
  getSheetData_(DAMAGE_SHEET_NAME_).forEach(function (d) {
    var rid = String(d.report_id);
    if (!ids[rid]) return;
    var t = num_(d.total_price);
    total += t;
    byId[rid] = (byId[rid] || 0) + t;
    var type = norm_(d.damage_type) || 'อื่นๆ';
    byType[type] = (byType[type] || 0) + t;
  });
  return { byId: byId, byType: byType, total: total };
}

// เลขรุ่นของข้อมูล: เปลี่ยนทุกครั้งที่มีการเขียนรายงาน/ความเสียหาย → แคชเก่าใช้ไม่ได้ทันที
// (เดิมอนุมัติหรือส่งรายงานแล้ว แดชบอร์ดยังแสดงตัวเลขเก่าได้นานถึง 60 วินาที)
function bumpDashVersion_() {
  try { CacheService.getScriptCache().put('dash_ver', Utilities.getUuid().slice(0, 8), 21600); } catch (e) { }
}

// แคชผลตามขอบเขตของผู้ใช้ (ไม่ใช่ตาม token) เพื่อให้คนในขอบเขตเดียวกันใช้แคชร่วมกัน
function dashCache_(name, s, province, fn) {
  var scope = (s.userId === 'public' && PUBLIC_DASHBOARD_) ? 'public-all'
            : s.role === 'reporter' ? 'own:' + creatorId_(s)
            : [s.role, s.province, s.district, s.school_id].join('|');
  var key = 'dash:' + name + ':' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, scope + '#' + norm_(province) + '#v' + (CacheService.getScriptCache().get('dash_ver') || '0')));
  var c = CacheService.getScriptCache();
  var hit = c.get(key);
  if (hit) return JSON.parse(hit);
  var result = fn();
  try { c.put(key, JSON.stringify(result), DASH_CACHE_SEC_); } catch (e) { /* เกิน 100KB: ข้ามแคช */ }
  return result;
}

/* ---------------- Stats ---------------- */

function getStats(token, province, affiliation) {
  var s = requireAuth_(token);
  return dashCache_('stats', s, dashKey_(province, affiliation), function () {
    var reports = dashboardReports_(s, province, affiliation);
    var dmg = damageByReport_(reports);

    var counts = { pending: 0, approved: 0, rejected: 0 };
    var teach = { open: 0, closed: 0, online: 0, unknown: 0 };
    var TEACH_KEY = { 'เรียนปกติ': 'open', 'หยุดทำการสอน': 'closed', 'เรียนออนไลน์': 'online' };
    var totalStudents = 0, severe = 0, risk = 0, byPlace = {};
    PLACE_TYPES_.forEach(function (t) { byPlace[t] = 0; });
    reports.forEach(function (r) {
      byPlace[placeTypeOf_(r)]++;
      if (hasTeaching_(r)) teach[TEACH_KEY[norm_(r.teaching_status)] || 'unknown']++;   // วัด/มัสยิด ไม่นับ
      var st = norm_(r.status);
      if (counts[st] !== undefined) counts[st]++;
      if (hasTeaching_(r)) totalStudents += parseInt(r.affected_students, 10) || 0;   // วัด/มัสยิด เป็นจำนวนพระ/ผู้ได้รับผลกระทบ ไม่ใช่นักเรียน
      var sev = severityOf_(r.water_level_cm);
      if (sev === 'severe') severe++; else if (sev === 'risk') risk++;
    });

    var top5 = reports.map(function (r) {
      return {
        school_name: norm_(r.school_name),
        province: norm_(r.province),
        total_damage: r2_(dmg.byId[String(r.id)] || 0),
        water_level_cm: num_(r.water_level_cm),
        status: norm_(r.status)
      };
    }).sort(function (a, b) { return b.total_damage - a.total_damage; }).slice(0, 5);

    return {
      totalReports: reports.length,
      pending: counts.pending, approved: counts.approved, rejected: counts.rejected,
      totalDamage: r2_(dmg.total),
      totalStudents: totalStudents,
      severeCount: severe,
      riskCount: risk,
      teaching: teach,
      byPlaceType: byPlace,
      top5Schools: top5
    };
  });
}

/* ---------------- Map ---------------- */

function getMapData(token, province, affiliation) {
  var s = requireAuth_(token);
  return dashCache_('map', s, dashKey_(province, affiliation), function () {
    var reports = dashboardReports_(s, province, affiliation);
    var byId = {}, byCode = {};
    getSheetData_(SCHOOL_SHEET_).forEach(function (sc) {
      byId[String(sc.id)] = sc;
      var code = normSchoolCode_(sc.school_code);
      if (code) byCode[code] = sc;
    });

    return reports.map(function (r) {
      var sc = byId[String(r.school_id)] || byCode[normSchoolCode_(r.school_code)] || {};
      // พิกัดที่ผู้รายงานกรอกในรายงานมาก่อน ถ้าไม่มีใช้พิกัดจากทะเบียนสถานศึกษา
      var useReport = num_(r.lat) && num_(r.lng);
      return {
        id: r.id,
        place_type: placeTypeOf_(r),
        school_code: normSchoolCode_(r.school_code || sc.school_code),
        school_name: norm_(r.school_name),
        province: norm_(r.province),
        district: norm_(r.district),
        lat: useReport ? num_(r.lat) : num_(sc.lat),
        lng: useReport ? num_(r.lng) : num_(sc.lng),
        water_level_cm: num_(r.water_level_cm),
        status: norm_(r.status),
        severity: severityOf_(r.water_level_cm),
        report_date: r.report_date instanceof Date ? r.report_date.toISOString() : norm_(r.report_date),
        affected_students: parseInt(r.affected_students, 10) || 0
      };
    }).filter(function (m) { return m.lat !== 0 && m.lng !== 0; });
  });
}

/* ---------------- Charts ---------------- */

function getChartData(token, province, affiliation) {
  var s = requireAuth_(token);
  return dashCache_('chart', s, dashKey_(province, affiliation), function () {
    var reports = dashboardReports_(s, province, affiliation);
    var tz = Session.getScriptTimeZone();
    var byProvince = {}, byMonth = {}, byMonthSevere = {}, byDistrict = {}, byAffiliation = {};
    var byStatus = { pending: 0, approved: 0, rejected: 0 };

    function inc(o, k) { o[k] = (o[k] || 0) + 1; }

    reports.forEach(function (r) {
      inc(byProvince, norm_(r.province) || 'ไม่ระบุ');
      inc(byDistrict, norm_(r.district) || 'ไม่ระบุ');
      inc(byAffiliation, norm_(r.affiliation) || 'ไม่ระบุ');
      var st = norm_(r.status);
      if (byStatus[st] !== undefined) byStatus[st]++;

      var dv = r.report_date || r.created_at;
      var d = dv instanceof Date ? dv : new Date(dv);
      if (!isNaN(d.getTime())) {
        var mk = Utilities.formatDate(d, tz, 'yyyy-MM');
        inc(byMonth, mk);
        if (severityOf_(r.water_level_cm) === 'severe') inc(byMonthSevere, mk);
      }
    });

    var byType = damageByReport_(reports).byType;
    Object.keys(byType).forEach(function (k) { byType[k] = r2_(byType[k]); });

    return {
      byProvince: byProvince, byMonth: byMonth, byMonthSevere: byMonthSevere, byDamageType: byType,
      byStatus: byStatus, byDistrict: byDistrict, byAffiliation: byAffiliation
    };
  });
}

/* ---------------- สรุปรายสังกัด (ใช้ทำปุ่มเลือกสังกัดและตารางเปรียบเทียบ) ---------------- */

function getAffiliationSummary(token, province) {
  var s = requireAuth_(token);
  return dashCache_('aff', s, dashKey_(province, ''), function () {
    var reports = dashboardReports_(s, province, '');
    var dmg = damageByReport_(reports);
    var map = {};
    reports.forEach(function (r) {
      var a = affOf_(r);
      var o = map[a] || (map[a] = { affiliation: a, reports: 0, severe: 0, risk: 0, pending: 0, approved: 0, students: 0, damage: 0 });
      o.reports++;
      var sev = severityOf_(r.water_level_cm);
      if (sev === 'severe') o.severe++; else if (sev === 'risk') o.risk++;
      var st = norm_(r.status);
      if (st === 'pending') o.pending++; else if (st === 'approved') o.approved++;
      if (hasTeaching_(r)) o.students += parseInt(r.affected_students, 10) || 0;
      o.damage += dmg.byId[String(r.id)] || 0;
    });
    return Object.keys(map).map(function (k) { map[k].damage = r2_(map[k].damage); return map[k]; })
      .sort(function (a, b) { return b.reports - a.reports || b.damage - a.damage; });
  });
}

/* ====================== Notifications ====================== */
// คอลัมน์ที่รองรับ: id, type, message, target_role, target_province, related_id, created_at, read_by
// (ทางเลือก) target_user — ส่งถึงผู้ใช้คนเดียว เช่น แจ้งผู้รายงานว่ารายงานถูกอนุมัติ

function addNotification_(type, message, targetRole, targetProvince, relatedId, targetUser) {
  withLock_(function () {
    var sheet = getSheet_(NOTIF_SHEET_);
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var v = {
      id: Utilities.getUuid(), type: norm_(type), message: cell_(message),
      target_role: norm_(targetRole), target_province: norm_(targetProvince),
      related_id: norm_(relatedId), created_at: new Date().toISOString(),
      read_by: '', target_user: norm_(targetUser)
    };
    sheet.appendRow(headers.map(function (h) { return v[h] !== undefined ? v[h] : ''; }));
  });
}

function canSeeNotif_(s, n) {
  if (s.userId === 'public') return false;              // ผู้ใช้ทั่วไปใช้ id ร่วมกัน → ไม่มีกล่องแจ้งเตือน
  var tu = norm_(n.target_user);
  if (tu) return tu === String(s.userId);               // ส่งถึงคนเดียว
  var role = norm_(n.target_role);
  if (s.role === 'admin') return role === 'admin' || role === '';
  if (role !== s.role) return false;
  var tp = norm_(n.target_province);
  return !tp || tp === norm_(s.province);               // เดิมไม่ได้กรองจังหวัดเลย
}

function readList_(v) {
  return norm_(v) ? norm_(v).split(',') : [];
}

function getNotifications(token) {
  var s = requireAuth_(token);
  var uid = String(s.userId);
  return getSheetData_(NOTIF_SHEET_)
    .filter(function (n) { return canSeeNotif_(s, n); })
    .sort(function (a, b) { return new Date(b.created_at) - new Date(a.created_at); })
    .slice(0, 50)
    .map(function (n) {
      return {
        id: n.id, type: n.type, message: n.message, related_id: n.related_id,
        created_at: n.created_at instanceof Date ? n.created_at.toISOString() : n.created_at,
        is_read: readList_(n.read_by).indexOf(uid) > -1   // เดิมใช้ indexOf บน string: id สั้นไปตรงกับ id อื่นได้
      };
    });
}

// อัปเดตเฉพาะคอลัมน์ read_by ของแถวที่ผู้ใช้เห็นได้ ภายใต้ lock
function markRead_(s, onlyId) {
  if (s.userId === 'public') return { success: true };
  var uid = String(s.userId);
  return withLock_(function () {
    var sheet = getSheet_(NOTIF_SHEET_);
    var data = sheet.getDataRange().getValues();
    var headers = data[0];
    var readIdx = headers.indexOf('read_by');
    if (readIdx === -1) throw new Error('ชีตแจ้งเตือนไม่มีคอลัมน์ read_by');

    var col = [], changed = false, found = !onlyId;
    for (var i = 1; i < data.length; i++) {
      var n = {};
      headers.forEach(function (h, j) { n[h] = data[i][j]; });
      var list = readList_(data[i][readIdx]);
      var target = onlyId ? String(n.id) === String(onlyId) : true;
      if (target && canSeeNotif_(s, n) && list.indexOf(uid) === -1) {
        list.push(uid); changed = true; found = true;
      } else if (target && canSeeNotif_(s, n)) {
        found = true;
      }
      col.push([list.join(',')]);
    }
    if (changed) sheet.getRange(2, readIdx + 1, col.length, 1).setValues(col);
    return { success: found };
  });
}

function markNotificationRead(token, notifId) {
  return markRead_(requireAuth_(token), notifId);
}

function markAllNotificationsRead(token) {
  return markRead_(requireAuth_(token), null);
}


/* ##################################################################
   ส่วน: ExportService.gs
   ################################################################## */

/* ====================================================================
   ExportService.gs — CSV, Copy to Sheet, Print Data  (ปรับปรุง)
   ใช้: AuthService.gs (requireRole_, norm_), AccessControl.gs (scopeReports_, REPORT_SHEET_)
        ReportService.gs (getReports)
   ==================================================================== */

var EXPORT_ROLES_      = ['admin', 'province', 'district', 'school', 'reporter']; // reporter ส่งออกได้เฉพาะรายงานของตัวเอง
var COPY_SHEET_ROLES_  = ['admin'];  // คัดลอกลงชีตได้เฉพาะ admin (ดูเหตุผลที่ exportCopyToSheet)
var EXPORT_TZ_         = 'Asia/Bangkok';
var USE_BUDDHIST_YEAR_ = true;       // แสดงปี พ.ศ. ในไฟล์ส่งออก
var MAX_EXPORT_ROWS_   = 20000;

var STATUS_TH_ = { approved: 'อนุมัติ', rejected: 'ไม่อนุมัติ', pending: 'รอดำเนินการ' };

var EXPORT_HEADERS_ = [
  'ลำดับ', 'ประเภท', 'รหัสหน่วยงาน', 'ชื่อหน่วยงาน', 'จังหวัด', 'อำเภอ', 'ตำบล', 'หมู่ที่', 'หมู่บ้าน', 'วันที่รายงาน',
  'วันเริ่มน้ำท่วม', 'วันสิ้นสุด', 'ระยะเวลาน้ำท่วม (วัน)', 'สถานการณ์น้ำ', 'สถานะการเรียนการสอน / ศาสนกิจ',
  'ระดับน้ำ (ซม.)', 'พื้นที่น้ำท่วม (ไร่)',
  'ห้องเรียนได้รับผลกระทบ', 'ผู้ได้รับผลกระทบ (นักเรียน/เด็ก/พระภิกษุ)', 'บุคลากรได้รับผลกระทบ',
  'สาเหตุ', 'มูลค่าความเสียหาย (บาท)', 'สถานะ', 'ผู้รายงาน', 'ละติจูด', 'ลองจิจูด'
];

// รูปแบบตัวเลขต่อคอลัมน์ (ใช้ตอนคัดลอกลงชีต) — อ้างด้วยชื่อหัวคอลัมน์ ไม่ผูกกับลำดับ
var EXPORT_NUMBER_FORMATS_ = {
  'ระยะเวลาน้ำท่วม (วัน)': '#,##0', 'ระดับน้ำ (ซม.)': '#,##0.##', 'พื้นที่น้ำท่วม (ไร่)': '#,##0.##',
  'ห้องเรียนได้รับผลกระทบ': '#,##0', 'ผู้ได้รับผลกระทบ (นักเรียน/เด็ก/พระภิกษุ)': '#,##0', 'บุคลากรได้รับผลกระทบ': '#,##0',
  'มูลค่าความเสียหาย (บาท)': '#,##0.00', 'ละติจูด': '0.000000', 'ลองจิจูด': '0.000000'
};

/* ---------------- Helpers ---------------- */

// กัน CSV/Formula injection: ข้อความขึ้นต้นด้วย = + - @ จะถูกรันเป็นสูตรใน Excel/Sheets
function safeText_(v) {
  var s = norm_(v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function n_(v) { var x = parseFloat(v); return isFinite(x) ? x : 0; }
function i_(v) { return parseInt(v, 10) || 0; }
function money_(v) { return Math.round(n_(v) * 100) / 100; }

// ระยะเวลาน้ำท่วม: นับรวมวันเริ่มและวันสิ้นสุด (เริ่ม 10 สิ้นสุด 14 = 5 วัน)
// ถ้ายังไม่มีวันสิ้นสุด นับถึงวันนี้และถือว่ายังท่วมอยู่
function floodDuration_(start, end) {
  var s = ymd_(start), e = ymd_(end);
  if (!s) return { days: '', ongoing: false, status: 'ไม่ระบุวันเริ่ม', text: '-' };
  var last = e || Utilities.formatDate(new Date(), EXPORT_TZ_, 'yyyy-MM-dd');
  if (last < s) return { days: '', ongoing: false, status: 'วันที่ไม่ถูกต้อง', text: '-' };
  var days = Math.round((new Date(last + 'T00:00:00Z') - new Date(s + 'T00:00:00Z')) / 864e5) + 1;
  var ongoing = !e;
  return {
    days: days, ongoing: ongoing,
    status: ongoing ? 'ยังท่วมอยู่' : 'สิ้นสุดแล้ว',
    text: days + ' วัน' + (ongoing ? ' (ยังท่วมอยู่)' : '')
  };
}

function fmtDate_(v) {
  if (v === '' || v == null) return '';
  var d = v instanceof Date ? v : new Date(v);
  if (isNaN(d.getTime())) return safeText_(v);
  var y = Number(Utilities.formatDate(d, EXPORT_TZ_, 'yyyy'));
  return Utilities.formatDate(d, EXPORT_TZ_, 'dd/MM/') + (USE_BUDDHIST_YEAR_ ? y + 543 : y);
}

// ดึงรายงานตาม filters ของ getReports แต่บังคับขอบเขตสิทธิ์ซ้ำอีกชั้น
// (ไม่พึ่งว่า getReports กรองสิทธิ์ถูกหรือไม่ และใช้ข้อมูลดิบจากชีตเพื่อให้ฟิลด์ครบ)
function exportReports_(token, filters, roles) {
  var s = requireRole_(token, roles);
  if (s.userId === 'public') throw new Error('ACCESS_DENIED');   // ผู้ใช้ทั่วไป (ไม่ล็อกอิน) ส่งออกไม่ได้
  var allowed = {};
  scopeReports_(s, getSheetData_(REPORT_SHEET_)).forEach(function (r) { allowed[String(r.id)] = r; });

  var reports = [];
  (getReports(token, filters) || []).forEach(function (r) {
    var raw = allowed[String(r.id)];
    if (raw) reports.push(raw);
  });
  if (reports.length > MAX_EXPORT_ROWS_) throw new Error('ข้อมูลมากเกินไป กรุณากรองให้แคบลง');

  var totals = {};
  getSheetData_('ความเสียหาย').forEach(function (d) {
    var k = String(d.report_id);                 // เดิมไม่แปลงเป็น String → ยอดเป็น 0 เมื่อชนิดข้อมูลไม่ตรง
    if (allowed[k]) totals[k] = (totals[k] || 0) + n_(d.total_price);
  });

  var byId = {}, byCode = {};
  getSheetData_('สถานศึกษา').forEach(function (sc) {
    byId[String(sc.id)] = sc;
    var c = normSchoolCode_(sc.school_code);
    if (c) byCode[c] = sc;
  });

  console.log('EXPORT by %s (%s) rows=%s', s.username, s.role, reports.length); // บันทึกการส่งออก
  return { session: s, reports: reports, totals: totals, schoolOf: function (r) {
    return byId[String(r.school_id)] || byCode[normSchoolCode_(r.school_code)] || {};
  } };
}

// รหัส + พิกัด: ใช้ค่าในรายงานก่อน ถ้าไม่มีใช้จากทะเบียนสถานศึกษา
function reportPlace_(r, sc) {
  var useReport = n_(r.lat) && n_(r.lng);
  return {
    code: normSchoolCode_(r.school_code) || normSchoolCode_(sc.school_code),
    lat: useReport ? n_(r.lat) : (n_(sc.lat) || ''),
    lng: useReport ? n_(r.lng) : (n_(sc.lng) || '')
  };
}

function buildRows_(reports, totals, schoolOf) {
  return reports.map(function (r, i) {
    var st = norm_(r.status);
    var fd = floodDuration_(r.flood_start, r.flood_end);
    var pl = reportPlace_(r, schoolOf ? schoolOf(r) : {});
    return [
      i + 1,
      placeTypeOf_(r),
      pl.code,
      safeText_(r.school_name), safeText_(r.province), safeText_(r.district),
      safeText_(r.subdistrict), safeText_(r.moo), safeText_(r.village),
      fmtDate_(r.report_date), fmtDate_(r.flood_start), fmtDate_(r.flood_end),
      fd.days, fd.status,
      statusOf_(r) || '-',
      n_(r.water_level_cm), n_(r.flood_area_rai),
      i_(r.affected_rooms), i_(r.affected_students), i_(r.affected_staff),
      safeText_(r.flood_cause),
      money_(totals[String(r.id)]),
      STATUS_TH_[st] || 'รอดำเนินการ',
      safeText_(r.reporter_name),
      pl.lat, pl.lng
    ];
  });
}

/* ---------------- CSV ---------------- */

function exportCSV(token, filters) {
  var x = exportReports_(token, filters, EXPORT_ROLES_);
  var rows = [EXPORT_HEADERS_].concat(buildRows_(x.reports, x.totals, x.schoolOf));

  var csv = rows.map(function (row) {
    return row.map(function (c) {
      return typeof c === 'number' ? String(c) : '"' + String(c).replace(/"/g, '""') + '"';
    }).join(',');
  }).join('\r\n');                                // Excel บน Windows อ่าน CRLF ได้ถูกต้องกว่า

  return '﻿' + csv + '\r\n';                // BOM ให้ Excel อ่านภาษาไทยถูก
}

/* ---------------- Copy to Sheet ---------------- */
// หมายเหตุ: ระบบใช้ล็อกอินของตัวเอง ไม่ใช่บัญชี Google ผู้ใช้ทั่วไปจึงเปิด URL ชีตไม่ได้อยู่แล้ว
// และถ้าแชร์ชีตให้เขา เขาจะเห็นทุกแท็บในไฟล์ จึงจำกัดไว้ที่ admin

function exportCopyToSheet(token, filters) {
  var x = exportReports_(token, filters, COPY_SHEET_ROLES_);
  var rows = buildRows_(x.reports, x.totals, x.schoolOf);

  var ss = getOrCreateSpreadsheet_();
  var ptName = PLACE_TYPES_.indexOf(norm_((filters || {}).place_type)) > -1 ? norm_(filters.place_type).replace(/\./g, '') + '_' : '';
  var base = 'ส่งออก_' + ptName + Utilities.formatDate(new Date(), EXPORT_TZ_, 'yyyy-MM-dd_HHmmss');
  var name = base, n = 1;
  while (ss.getSheetByName(name)) name = base + '_' + (++n);   // เดิมกดซ้ำในนาทีเดียวกันจะ error
  var sheet = ss.insertSheet(name);

  sheet.getRange(1, 1, 1, EXPORT_HEADERS_.length).setValues([EXPORT_HEADERS_])
       .setFontWeight('bold').setBackground('#e2e8f0');
  if (rows.length) {
    sheet.getRange(2, EXPORT_HEADERS_.indexOf('รหัสหน่วยงาน') + 1, rows.length, 1).setNumberFormat('@');   // รหัสเป็นข้อความ (ไม่ให้ 0 นำหน้าหาย)
    sheet.getRange(2, 1, rows.length, EXPORT_HEADERS_.length).setValues(rows);
    Object.keys(EXPORT_NUMBER_FORMATS_).forEach(function (h) {
      var c = EXPORT_HEADERS_.indexOf(h);
      if (c > -1) sheet.getRange(2, c + 1, rows.length, 1).setNumberFormat(EXPORT_NUMBER_FORMATS_[h]);
    });
  }
  sheet.setFrozenRows(1);
  sheet.autoResizeColumns(1, EXPORT_HEADERS_.length);

  return { success: true, sheetName: name, url: ss.getUrl() + '#gid=' + sheet.getSheetId() };
}

/* ---------------- Print ---------------- */
// คืนเฉพาะ string/number: ถ้าคืน Date object ผ่าน google.script.run ทั้งผลลัพธ์จะกลายเป็น null

function exportPrintData(token, filters) {
  var x = exportReports_(token, filters, EXPORT_ROLES_);
  var grand = 0;
  var list = x.reports.map(function (r, i) {
    var total = money_(x.totals[String(r.id)]);
    grand += total;
    var st = norm_(r.status);
    var fd = floodDuration_(r.flood_start, r.flood_end);
    var pl = reportPlace_(r, x.schoolOf(r));
    return {
      no: i + 1,
      place_type: placeTypeOf_(r),
      school_code: pl.code,
      school_name: norm_(r.school_name),
      province: norm_(r.province),
      district: norm_(r.district),
      report_date: fmtDate_(r.report_date),
      flood_start: fmtDate_(r.flood_start),
      flood_end: fmtDate_(r.flood_end),
      flood_days: fd.days,
      flood_ongoing: fd.ongoing,
      flood_duration_text: fd.text,
      teaching_status: statusOf_(r),
      lat: pl.lat,
      lng: pl.lng,
      water_level_cm: n_(r.water_level_cm),
      affected_students: i_(r.affected_students),
      flood_cause: norm_(r.flood_cause),
      damage_total: total,
      status: st,
      status_th: STATUS_TH_[st] || 'รอดำเนินการ'
    };
  });

  var now = new Date();
  var y = Number(Utilities.formatDate(now, EXPORT_TZ_, 'yyyy'));
  return {
    reports: list,
    grandTotal: money_(grand),
    exportDate: Utilities.formatDate(now, EXPORT_TZ_, 'dd/MM/') + (USE_BUDDHIST_YEAR_ ? y + 543 : y) +
                Utilities.formatDate(now, EXPORT_TZ_, ' HH:mm'),
    exportBy: norm_(x.session.fullname)
  };
}

/* ====================================================================
   ข้อมูลจำลองสำหรับสาธิต (ไม่ลบข้อมูลจริง)
   addDemoData()    — เพิ่มรายงานจำลองครบ 4 ประเภท (โรงเรียน/วัด/มัสยิด/ศพด.) จ.นราธิวาส
                      ชื่อหน่วยงานมีคำว่า "(ตัวอย่าง)" และรหัสขึ้นต้นด้วย demo-
   removeDemoData() — ลบเฉพาะข้อมูลจำลองทั้งหมด (รายงาน ความเสียหาย ทะเบียน การแจ้งเตือน)
   วิธีใช้: เปิด Apps Script → เลือกฟังก์ชัน addDemoData → กด Run
   ==================================================================== */
var DEMO_PREFIX_ = 'demo-';
var DEMO_TAG_ = '(ตัวอย่าง)';

function addDemoData() {
  assertOwner_();
  initSheets_();
  var exists = getSheetData_(REPORT_SHEET_).some(function (r) { return String(r.id).indexOf(DEMO_PREFIX_) === 0; });
  if (exists) throw new Error('มีข้อมูลจำลองอยู่แล้ว — ถ้าต้องการสร้างใหม่ ให้รัน removeDemoData ก่อน');

  var P = 'นราธิวาส';
  var D = {   // พิกัดโดยประมาณของแต่ละอำเภอ
    'เมืองนราธิวาส': [6.4260, 101.8230], 'ตากใบ': [6.2570, 102.0530], 'บาเจาะ': [6.5130, 101.6660],
    'ยี่งอ': [6.3830, 101.7180], 'ระแงะ': [6.2970, 101.7270], 'รือเสาะ': [6.3850, 101.5130],
    'ศรีสาคร': [6.2340, 101.4880], 'แว้ง': [5.9370, 101.8360], 'สุคิริน': [5.9570, 101.7160],
    'สุไหงโก-ลก': [6.0280, 101.9660], 'สุไหงปาดี': [6.0960, 101.8810], 'จะแนะ': [6.0830, 101.6000],
    'เจาะไอร้อง': [6.2330, 101.8500]
  };
  // [ประเภท, ชื่อ, อำเภอ, สังกัด, ระดับน้ำ(ซม.), ไร่, ผู้ได้รับผลกระทบ, บุคลากร, ห้อง, สถานะการสอน/ศาสนกิจ, สถานะรายงาน, เริ่มท่วม(วันก่อน), สิ้นสุด(วันก่อน|null), สาเหตุ, ตำบล, หมู่, หมู่บ้าน]
  var A = 'approved', W = 'pending', X = 'rejected';
  var rows = [
    ['โรงเรียน', 'โรงเรียนบ้านทอน', 'เมืองนราธิวาส', 'สพป.นธ 1', 85, 6, 320, 24, 12, 'หยุดทำการสอน', A, 3, null, 'ฝนตกหนัก'],
    ['โรงเรียน', 'โรงเรียนบ้านกะลุวอ', 'เมืองนราธิวาส', 'สพป.นธ 1', 45, 3, 180, 15, 6, 'เรียนออนไลน์', A, 2, null, 'น้ำล้นตลิ่ง'],
    ['โรงเรียน', 'โรงเรียนบ้านตะปอเยาะ', 'ยี่งอ', 'สพป.นธ 1', 20, 1.5, 95, 9, 3, 'เรียนปกติ', A, 4, 1, 'ระบบระบายน้ำไม่ดี'],
    ['โรงเรียน', 'โรงเรียนบ้านบือราแง', 'ระแงะ', 'สพป.นธ 2', 70, 8, 260, 20, 10, 'หยุดทำการสอน', A, 3, null, 'น้ำป่าไหลหลาก'],
    ['โรงเรียน', 'โรงเรียนบ้านไอปาโจ', 'รือเสาะ', 'สพป.นธ 2', 35, 2, 140, 12, 5, 'เรียนออนไลน์', W, 2, null, 'ฝนตกหนัก'],
    ['โรงเรียน', 'โรงเรียนบ้านโต๊ะเด็ง', 'สุไหงปาดี', 'สพป.นธ 3', 95, 10, 410, 30, 16, 'หยุดทำการสอน', A, 4, null, 'น้ำล้นตลิ่ง'],
    ['โรงเรียน', 'โรงเรียนบ้านลูโบะบายะ', 'แว้ง', 'สพป.นธ 3', 15, 1, 60, 6, 2, 'เรียนปกติ', A, 3, 1, 'ฝนตกหนัก'],
    ['โรงเรียน', 'โรงเรียนนราสิกขาลัย', 'เมืองนราธิวาส', 'สพม.นธ', 55, 4, 950, 60, 18, 'เรียนออนไลน์', A, 2, null, 'ระบบระบายน้ำไม่ดี'],
    ['โรงเรียน', 'โรงเรียนตากใบวิทยาคม', 'ตากใบ', 'สพม.นธ', 75, 7, 720, 48, 20, 'หยุดทำการสอน', A, 3, null, 'น้ำล้นตลิ่ง'],
    ['โรงเรียน', 'โรงเรียนอัล-ฮิดายะห์', 'บาเจาะ', 'สช. (ในระบบ)', 40, 2.5, 380, 22, 9, 'หยุดทำการสอน', W, 2, null, 'ฝนตกหนัก'],
    ['โรงเรียน', 'วิทยาลัยการอาชีพตากใบ', 'ตากใบ', 'สอศ.', 30, 3, 210, 18, 6, 'เรียนออนไลน์', A, 2, null, 'น้ำล้นตลิ่ง'],
    ['โรงเรียน', 'โรงเรียนเทศบาล 2 บ้านบางนรา', 'เมืองนราธิวาส', 'อปท./เทศบาล', 25, 1, 230, 16, 4, 'เรียนปกติ', A, 3, 0, 'ระบบระบายน้ำไม่ดี'],
    ['โรงเรียน', 'โรงเรียนตำรวจตระเวนชายแดนบ้านไอบาเยาะ', 'สุคิริน', 'ตร.', 60, 5, 85, 7, 4, 'หยุดทำการสอน', A, 2, null, 'น้ำป่าไหลหลาก'],
    ['โรงเรียน', 'ศูนย์การศึกษาพิเศษ เขต 9', 'เมืองนราธิวาส', 'สศศ.', 10, 0.5, 40, 12, 1, 'เรียนปกติ', X, 1, 0, 'ฝนตกหนัก'],
    ['วัด', 'วัดชลธาราสิงเห', 'ตากใบ', '', 65, 4, 18, 0, 0, 'ไม่สามารถปฏิบัติศาสนกิจได้', A, 3, null, 'น้ำล้นตลิ่ง', 'เจ๊ะเห', '1', 'บ้านท่าพรุ'],
    ['วัด', 'วัดเขากง', 'เมืองนราธิวาส', '', 30, 2, 9, 0, 0, 'สามารถปฏิบัติศาสนกิจได้', A, 2, null, 'ฝนตกหนัก', 'ลำภู', '4', 'บ้านเขากง'],
    ['วัด', 'วัดโคกมะเฟือง', 'บาเจาะ', '', 80, 6, 12, 0, 0, 'ไม่สามารถปฏิบัติศาสนกิจได้', A, 4, null, 'น้ำป่าไหลหลาก', 'บาเระเหนือ', '2', 'บ้านโคก'],
    ['วัด', 'วัดสุวรรณาราม', 'สุไหงโก-ลก', '', 15, 1, 6, 0, 0, 'สามารถปฏิบัติศาสนกิจได้', W, 2, 0, 'ระบบระบายน้ำไม่ดี', 'สุไหงโก-ลก', '3', 'บ้านโก-ลก'],
    ['วัด', 'วัดราษฎร์สโมสร', 'ระแงะ', '', 40, 3, 7, 0, 0, 'สามารถปฏิบัติศาสนกิจได้', A, 3, null, 'ฝนตกหนัก', 'ตันหยงมัส', '5', 'บ้านตันหยงมัส'],
    ['มัสยิด', 'มัสยิดกลางจังหวัดนราธิวาส', 'เมืองนราธิวาส', '', 35, 2, 450, 0, 0, 'สามารถปฏิบัติศาสนกิจได้', A, 2, null, 'ระบบระบายน้ำไม่ดี', 'บางนาค', '2', 'บ้านบางนาค'],
    ['มัสยิด', 'มัสยิดตะโละมาเนาะ', 'บาเจาะ', '', 90, 5, 220, 0, 0, 'ไม่สามารถปฏิบัติศาสนกิจได้', A, 4, null, 'น้ำป่าไหลหลาก', 'ลุโบะสาวอ', '3', 'บ้านตะโละมาเนาะ'],
    ['มัสยิด', 'มัสยิดบ้านปูโป๊ะ', 'ตากใบ', '', 70, 4, 180, 0, 0, 'ไม่สามารถปฏิบัติศาสนกิจได้', A, 3, null, 'น้ำล้นตลิ่ง', 'ไพรวัน', '6', 'บ้านปูโป๊ะ'],
    ['มัสยิด', 'มัสยิดดารุลอามาน', 'รือเสาะ', '', 25, 1.5, 140, 0, 0, 'สามารถปฏิบัติศาสนกิจได้', W, 2, null, 'ฝนตกหนัก', 'รือเสาะ', '1', 'บ้านรือเสาะ'],
    ['มัสยิด', 'มัสยิดนูรุลฮูดา', 'จะแนะ', '', 50, 3, 160, 0, 0, 'สามารถปฏิบัติศาสนกิจได้', A, 3, null, 'น้ำป่าไหลหลาก', 'จะแนะ', '4', 'บ้านบาโงฮูมอ'],
    ['ศพด.', 'ศพด.บ้านกำปงบารู', 'เมืองนราธิวาส', 'ศพด.', 60, 1, 45, 4, 2, 'หยุดทำการสอน', A, 3, null, 'น้ำล้นตลิ่ง'],
    ['ศพด.', 'ศพด.เทศบาลตำบลตากใบ', 'ตากใบ', 'อปท./เทศบาล', 40, 0.5, 38, 3, 2, 'หยุดทำการสอน', A, 3, null, 'ฝนตกหนัก'],
    ['ศพด.', 'ศพด.บ้านบาเระ', 'บาเจาะ', 'ศพด.', 20, 0.5, 30, 3, 1, 'เรียนปกติ', A, 2, 0, 'ระบบระบายน้ำไม่ดี'],
    ['ศพด.', 'ศพด.มัสยิดบ้านจือแรตูลี', 'ระแงะ', 'ศพด.', 75, 1, 52, 5, 3, 'หยุดทำการสอน', W, 4, null, 'น้ำป่าไหลหลาก'],
    ['ศพด.', 'ศพด.อบต.ปะลุรู', 'สุไหงปาดี', 'อปท./เทศบาล', 10, 0.3, 25, 2, 1, 'เรียนปกติ', A, 2, 1, 'ฝนตกหนัก']
  ];
  // หน่วยงานในทะเบียนที่ยังไม่ส่งรายงาน (ให้หน้า "สถานะหน่วยงาน" มีช่อง "ยังไม่มีรายงาน")
  var noReport = [
    ['โรงเรียน', 'โรงเรียนบ้านจะแนะ', 'จะแนะ', 'สพป.นธ 2'],
    ['โรงเรียน', 'โรงเรียนบ้านศรีสาคร', 'ศรีสาคร', 'สพป.นธ 2'],
    ['วัด', 'วัดประชาภิรมย์', 'เจาะไอร้อง', ''],
    ['ศพด.', 'ศพด.บ้านกูวา', 'เจาะไอร้อง', 'ศพด.']
  ];

  var tz = REPORT_TZ_;
  var day = function (n) { return Utilities.formatDate(new Date(Date.now() - n * 86400000), tz, 'yyyy-MM-dd'); };
  var nowIso = new Date().toISOString();
  var jitter = function (i, k) { return ((i * 37 + k * 17) % 100 - 50) / 2500; };   // กระจายจุดบนแผนที่ ±0.02°

  // ---------- ทะเบียนหน่วยงาน ----------
  var schoolSheet = getSheet_('สถานศึกษา');
  var sh = headersOf_(schoolSheet);
  var regRows = [], regIdOf = {};
  rows.concat(noReport).forEach(function (x, i) {
    if (x[0] === 'มัสยิด' && i < rows.length) return;   // มัสยิดยังไม่อยู่ในทะเบียน (ใช้พิกัดจากรายงาน)
    var id = DEMO_PREFIX_ + 'sc-' + (i + 1);
    var c = D[x[2]];
    var code = x[0] === 'โรงเรียน' ? String(96010000 + i + 1) : (x[0] === 'ศพด.' ? 'CDC-' + (900 + i) : '');
    regIdOf[i] = { id: id, code: code };
    var v = {
      id: id, name: x[1] + ' ' + DEMO_TAG_, province: P, district: x[2], address: 'อ.' + x[2] + ' จ.' + P,
      lat: +(c[0] + jitter(i, 1)).toFixed(6), lng: +(c[1] + jitter(i, 2)).toFixed(6), contact: '', active: true,
      school_code: code, place_type: x[0]
    };
    regRows.push(protectRow_(sh.map(function (h) { return v[h] !== undefined ? v[h] : ''; })));
  });

  // ---------- รายงาน + ความเสียหาย ----------
  var reportSheet = getSheet_(REPORT_SHEET_);
  var rh = headersOf_(reportSheet);
  var damageSheet = getSheet_(DAMAGE_SHEET_);
  var dh = headersOf_(damageSheet);
  var repRows = [], dmgRows = [];
  var DMG = {
    'โรงเรียน': [['อาคาร/สิ่งปลูกสร้าง', 'ซ่อมพื้นและผนังห้องเรียน', 'ห้อง', 18000], ['อุปกรณ์การเรียน', 'โต๊ะเก้าอี้นักเรียน', 'ชุด', 1800], ['ระบบไฟฟ้า', 'ซ่อมระบบไฟฟ้าชั้นล่าง', 'รายการ', 25000], ['อุปกรณ์การเรียน', 'คอมพิวเตอร์', 'เครื่อง', 16000]],
    'ศพด.': [['อาคาร/สิ่งปลูกสร้าง', 'ซ่อมพื้นห้องเด็กเล็ก', 'ห้อง', 15000], ['วัสดุครุภัณฑ์', 'ที่นอนและของเล่น', 'ชุด', 900]],
    'วัด': [['อาคาร/สิ่งปลูกสร้าง', 'ซ่อมศาลาการเปรียญ', 'หลัง', 45000], ['ระบบไฟฟ้า', 'ซ่อมระบบไฟฟ้า', 'รายการ', 12000]],
    'มัสยิด': [['อาคาร/สิ่งปลูกสร้าง', 'ซ่อมพื้นอาคารละหมาด', 'หลัง', 40000], ['ระบบประปา', 'ซ่อมที่อาบน้ำละหมาด', 'รายการ', 9000]]
  };
  var addReport = function (x, i, suffix, daysBack, override) {
    var id = DEMO_PREFIX_ + 'rp-' + (i + 1) + suffix;
    var c = D[x[2]];
    var reg = regIdOf[i] || { id: '', code: '' };
    var religious = x[0] === 'วัด' || x[0] === 'มัสยิด';
    var v = {
      id: id, school_id: reg.id, school_name: x[1] + ' ' + DEMO_TAG_, province: P, district: x[2],
      reporter_id: 'demo', reporter_name: 'ข้อมูลจำลอง', reporter_phone: '0800000000',
      report_date: day(daysBack), flood_start: day(x[11] + daysBack), flood_end: x[12] === null ? '' : day(x[12] + daysBack),
      water_level_cm: x[4], flood_area_rai: x[5], affected_rooms: religious ? '' : x[8], affected_students: x[6],
      affected_staff: religious ? '' : x[7], flood_cause: x[13], affiliation: x[3],
      description: '[ข้อมูลจำลองเพื่อสาธิต] ' + (x[4] >= 60 ? 'น้ำท่วมสูง เข้าพื้นที่อาคารชั้นล่าง' : x[4] >= 30 ? 'น้ำท่วมบริเวณลานและทางเข้า' : 'น้ำท่วมขังเล็กน้อย'),
      image_folder_id: '', status: x[10], approved_by: x[10] === 'pending' ? '' : 'ข้อมูลจำลอง',
      approved_at: x[10] === 'pending' ? '' : nowIso, created_at: nowIso,
      school_code: reg.code, lat: +(c[0] + jitter(i, 3)).toFixed(6), lng: +(c[1] + jitter(i, 4)).toFixed(6),
      teaching_status: x[9], place_type: x[0], village: x[16] || '', moo: x[15] || '', subdistrict: x[14] || ''
    };
    Object.keys(override || {}).forEach(function (k) { v[k] = override[k]; });
    repRows.push(protectRow_(rh.map(function (h) { return v[h] !== undefined ? v[h] : ''; })));
    if (v.water_level_cm >= 20) {
      var items = DMG[x[0]], n = v.water_level_cm >= 60 ? items.length : Math.min(2, items.length);
      for (var k = 0; k < n; k++) {
        var it = items[k], q = Math.max(1, Math.round((v.water_level_cm / 20) * (k + 1)));
        var d = { id: id + '-d' + (k + 1), report_id: id, damage_type: it[0], item_name: it[1], quantity: q, unit: it[2],
                  unit_price: it[3], total_price: q * it[3], note: '', updated_by: 'ข้อมูลจำลอง', updated_at: nowIso };
        dmgRows.push(protectRow_(dh.map(function (h) { return d[h] !== undefined ? d[h] : ''; })));
      }
    }
  };
  rows.forEach(function (x, i) {
    addReport(x, i, '', 0);
    // รายงานก่อนหน้าของบางหน่วยงาน (แสดงว่าสถานะใช้ "รายงานล่าสุด")
    if (i % 5 === 0) {
      var older = x[0] === 'วัด' || x[0] === 'มัสยิด' ? 'สามารถปฏิบัติศาสนกิจได้' : 'เรียนปกติ';
      addReport(x, i, '-old', 2, { water_level_cm: Math.round(x[4] / 3), teaching_status: older, status: 'approved', flood_end: '' });
    }
  });

  withLock_(function () {
    if (regRows.length) schoolSheet.getRange(schoolSheet.getLastRow() + 1, 1, regRows.length, sh.length).setValues(regRows);
    reportSheet.getRange(reportSheet.getLastRow() + 1, 1, repRows.length, rh.length).setValues(repRows);
    if (dmgRows.length) damageSheet.getRange(damageSheet.getLastRow() + 1, 1, dmgRows.length, dh.length).setValues(dmgRows);
  });
  bumpDashVersion_();
  var msg = '✅ เพิ่มข้อมูลจำลองแล้ว: รายงาน ' + repRows.length + ' | ทะเบียนหน่วยงาน ' + regRows.length + ' | รายการความเสียหาย ' + dmgRows.length +
            ' — ลบทั้งหมดได้ด้วย removeDemoData';
  Logger.log(msg);
  return msg;
}

function removeDemoData() {
  assertOwner_();
  var isDemo = function (v) { return String(v).indexOf(DEMO_PREFIX_) === 0; };
  var set = {};
  getSheetData_(REPORT_SHEET_).forEach(function (r) { if (isDemo(r.id)) set[String(r.id)] = true; });
  getSheetData_('สถานศึกษา').forEach(function (r) { if (isDemo(r.id)) set[String(r.id)] = true; });
  getSheetData_(DAMAGE_SHEET_).forEach(function (r) { if (isDemo(r.id)) set[String(r.id)] = true; });
  var n = {
    reports: deleteRowsWhere_(REPORT_SHEET_, 'id', set),
    damages: deleteRowsWhere_(DAMAGE_SHEET_, 'report_id', set),
    registry: deleteRowsWhere_('สถานศึกษา', 'id', set)
  };
  try { n.notifications = deleteRowsWhere_(NOTIF_SHEET_, 'related_id', set); } catch (e) { }
  bumpDashVersion_();
  var msg = '🗑️ ลบข้อมูลจำลองแล้ว: รายงาน ' + n.reports + ' | ความเสียหาย ' + n.damages + ' | ทะเบียนหน่วยงาน ' + n.registry;
  Logger.log(msg);
  return msg;
}
