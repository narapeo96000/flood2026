/* ตัวช่วยหน้า login: ปุ่มแสดง/ซ่อนรหัสผ่าน + จำชื่อผู้ใช้ + ให้เบราว์เซอร์จำรหัสผ่าน
   ไม่เก็บรหัสผ่านไว้ในระบบหรือ localStorage — ให้ตัวจัดการรหัสผ่านของเบราว์เซอร์เก็บแทน (ปลอดภัยกว่า) */
(function () {
  'use strict';
  var KEY = 'fc_remember_user';
  var last = null;
  var st = document.createElement('style');
  st.textContent =
    '.pw-wrap{position:relative;display:block}.pw-wrap>input{width:100%;padding-right:46px!important;box-sizing:border-box}' +
    '.pw-eye{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:38px;height:34px;border:0;background:transparent;cursor:pointer;font-size:18px;line-height:1;color:inherit;opacity:.75}' +
    '.pw-eye:hover,.pw-eye:focus-visible{opacity:1}' +
    '.pw-remember{display:flex!important;align-items:center;gap:8px;margin:8px 0 12px;font-size:.92rem;font-weight:400;cursor:pointer}' +
    '.pw-remember input{width:auto!important;margin:0}';
  document.head.appendChild(st);

  function enhance(form, userSel, passSel) {
    if (!form || form.dataset.pwEnhanced) return;
    var user = form.querySelector(userSel), pass = form.querySelector(passSel);
    if (!user || !pass) return;
    form.dataset.pwEnhanced = '1';

    var wrap = document.createElement('span');
    wrap.className = 'pw-wrap';
    pass.parentNode.insertBefore(wrap, pass);
    wrap.appendChild(pass);
    var eye = document.createElement('button');
    eye.type = 'button'; eye.className = 'pw-eye';
    eye.setAttribute('aria-label', 'แสดงรหัสผ่าน'); eye.setAttribute('aria-pressed', 'false'); eye.title = 'แสดง/ซ่อนรหัสผ่าน';
    eye.textContent = '👁';
    eye.onclick = function () {
      var show = pass.type === 'password';
      pass.type = show ? 'text' : 'password';
      eye.textContent = show ? '🙈' : '👁';
      eye.setAttribute('aria-label', show ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน');
      eye.setAttribute('aria-pressed', show ? 'true' : 'false');
    };
    wrap.appendChild(eye);

    var lab = document.createElement('label');
    lab.className = 'pw-remember';
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    lab.appendChild(cb);
    lab.appendChild(document.createTextNode('จำชื่อผู้ใช้ไว้ในเครื่องนี้'));
    var anchor = wrap.closest('.form-group') || wrap.parentNode;
    anchor.parentNode.insertBefore(lab, anchor.nextSibling);

    var saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) {}
    if (saved) { user.value = saved; cb.checked = true; }

    function capture() {
      last = { id: user.value.trim(), password: pass.value };
      try { if (cb.checked && user.value.trim()) localStorage.setItem(KEY, user.value.trim()); else localStorage.removeItem(KEY); } catch (e) {}
      if (pass.type === 'text') eye.onclick();   // ซ่อนรหัสผ่านกลับเมื่อส่งฟอร์ม
    }
    form._fcCapture = capture;   // ฟอร์มที่ไม่มีปุ่ม submit ของตัวเอง (เช่น กล่องโต้ตอบ) เรียกใช้เอง
    form.addEventListener('submit', capture, true);
  }

  /* เรียกเมื่อเข้าสู่ระบบสำเร็จ: ขอให้เบราว์เซอร์เสนอบันทึกรหัสผ่าน (ฟอร์มที่ส่งด้วย fetch ไม่ถูกจับอัตโนมัติ) */
  function saved() {
    var c = last; last = null;
    if (!c || !c.id || !c.password) return;
    try {
      if (window.PasswordCredential && navigator.credentials && navigator.credentials.store) {
        navigator.credentials.store(new window.PasswordCredential({ id: c.id, password: c.password, name: c.id })).catch(function () {});
      }
    } catch (e) {}
  }
  function discard() { last = null; }

  window.fcLogin = { enhance: enhance, saved: saved, discard: discard };
})();
