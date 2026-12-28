// หน้าลงทะเบียนด้วย LINE
(function () {
  const $ = (s) => document.querySelector(s);
  const q = new URLSearchParams(location.search);
  const ERRORS = {
    not_configured: 'ระบบยังไม่ได้เปิดใช้การเข้าสู่ระบบด้วย LINE กรุณาติดต่อผู้ดูแลระบบ',
    cancelled: 'ยกเลิกการเข้าสู่ระบบด้วย LINE',
    state: 'หมดเวลาหรือคำขอไม่ถูกต้อง กรุณาลองใหม่',
    token: 'ยืนยันตัวตนกับ LINE ไม่สำเร็จ กรุณาลองใหม่',
    verify: 'ยืนยันตัวตนกับ LINE ไม่สำเร็จ กรุณาลองใหม่',
  };

  function message(text, kind) {
    const m = $('#msg');
    m.textContent = text;
    m.className = 'card ' + (kind || '');
    m.hidden = false;
  }

  function toggleSchool() {
    const role = $('#reg-form').role.value;
    $('#school-fields').hidden = !(role === 'school' || role === 'reporter');
  }

  async function init() {
    if (q.get('status') === 'pending') message('ส่งคำขอลงทะเบียนแล้ว อยู่ระหว่างรอผู้ดูแลระบบอนุมัติ เมื่ออนุมัติแล้วเข้าสู่ระบบด้วย LINE ได้ทันที', 'ok');
    if (q.get('status') === 'suspended') message('บัญชีนี้ถูกระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ', 'warn');
    if (q.get('error')) message(ERRORS[q.get('error')] || 'เกิดข้อผิดพลาด กรุณาลองใหม่', 'warn');

    const st = await fetch('/api/auth/line/status', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => ({}));
    if (!st.registering) {
      $('#start').hidden = q.get('status') === 'pending';
      return;
    }
    const f = $('#reg-form');
    $('#line-name').textContent = st.name || '-';
    if (st.name) f.fullname.value = st.name;
    f.hidden = false;
    f.role.onchange = toggleSchool;
    toggleSchool();

    const opt = await fetch('/api/auth/line/options').then((r) => r.json()).catch(() => ({ affiliations: [], districts: [] }));
    for (const a of opt.affiliations || []) f.affiliation_id.add(new Option((a.short_name || a.id) + ' — ' + a.name, a.id));
    for (const d of opt.districts || []) f.district.add(new Option(d, d));
    const isOther = () => /อื่น\s*ๆ/.test(f.affiliation_id.options[f.affiliation_id.selectedIndex]?.text || '');
    f.affiliation_id.addEventListener('change', () => { $('#aff-other').hidden = !isOther(); });

    f.onsubmit = async (e) => {
      e.preventDefault();
      $('#reg-err').textContent = '';
      const body = Object.fromEntries(new FormData(f).entries());
      const other = String(body.affiliation_other || '').trim();
      delete body.affiliation_other;
      if (other && isOther()) body.note = ('สังกัด: ' + other + (body.note ? ' · ' + body.note : '')).slice(0, 500);
      const btn = f.querySelector('button');
      btn.disabled = true;
      try {
        const r = await fetch('/api/auth/line/register', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const j = await r.json().catch(() => ({}));
        if (!j.ok) throw new Error(j.message || 'ส่งคำขอไม่สำเร็จ');
        f.hidden = true;
        message('ส่งคำขอลงทะเบียนแล้ว อยู่ระหว่างรอผู้ดูแลระบบอนุมัติ เมื่ออนุมัติแล้วเข้าสู่ระบบด้วย LINE ได้ทันที', 'ok');
      } catch (err) {
        $('#reg-err').textContent = err.message;
      } finally {
        btn.disabled = false;
      }
    };
  }
  init();
})();
