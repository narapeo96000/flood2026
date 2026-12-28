/* NARAPEO FLOOD CARE — หน้าเจ้าหน้าที่ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const thTime = (iso) => (iso ? new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const STATUS_TH = { new: 'ใหม่', acknowledged: 'รับเรื่องแล้ว', resolved: 'ช่วยเหลือแล้ว', invalid: 'ไม่ใช่เหตุจริง' };
const LEVEL_TH = { info: 'ข่าวสาร', watch: 'เฝ้าระวัง', warning: 'เตือนภัย', severe: 'อันตราย' };

let me = null, districts = [], config = null;

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    ...opts,
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  const j = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/auth/login') { showLogin(); throw new Error(j.message || 'unauthorized'); }
  if (!res.ok) throw new Error(j.message || j.error || 'HTTP ' + res.status);
  return j;
}

/* ---------- เข้าสู่ระบบ ---------- */
function showLogin() {
  me = null;
  $('#login').hidden = false;
  $('#app').hidden = true;
  $('#logout').hidden = true;
  $('#who').textContent = 'ยังไม่ได้เข้าสู่ระบบ';
}
async function onLogin(e) {
  e.preventDefault();
  const f = e.target;
  $('#login-err').textContent = '';
  try {
    const r = await api('/auth/login', { method: 'POST', body: { username: f.username.value, password: f.password.value } });
    window.fcLogin?.saved();
    f.reset();
    if (r.token) localStorage.setItem('flood_token', r.token); // ใช้ต่อในหน้าระบบรายงาน (/report)
    await start(r.user);
  } catch (err) {
    window.fcLogin?.discard();
    $('#login-err').textContent = err.message;
  }
}

/* ---------- แท็บ ---------- */
const can = (k) => !k || me.perms?.[k] === 2;
function showTab(name) {
  if (!can($(`[data-tab="${name}"]`)?.dataset.perm)) return;
  $$('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $$('.tab').forEach((t) => (t.hidden = t.id !== 'tab-' + name));
  if (name === 'sos') { loadSOS(); setTimeout(() => sosMap?.invalidateSize(), 50); }
  if (name === 'alerts') loadAlerts();
  if (name === 'hotlines') loadHotlines();
  if (name === 'shelters') loadShelters();
  if (name === 'regs') loadRegs();
  if (name === 'schools') loadSchools();
  if (name === 'survey') loadSurvey();
  if (name === 'system') loadOverview();
}
function applyRoles() {
  $$('[data-role]').forEach((el) => (el.hidden = !el.dataset.role.split(',').includes(me.role)));
  // สิทธิ์ที่ผู้ดูแลระบบกำหนด: 0 = ซ่อน · 1 = แสดงแต่ล็อก · 2 = ใช้งานได้
  $$('[data-perm]').forEach((el) => {
    const lv = me.perms?.[el.dataset.perm] || 0, tab = el.dataset.tab;
    el.hidden = tab ? !lv : lv !== 2;
    if (tab) { el.disabled = lv === 1; el.title = lv === 1 ? 'ผู้ดูแลระบบยังไม่อนุญาต' : ''; }
  });
}

/* ---------- SOS ---------- */
function beep() {
  try {
    const ctx = new AudioContext();
    [0, 0.3, 0.6].forEach((t) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.2;
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.18);
    });
  } catch {}
}
let sosMap, sosLayer, lastNewIds = new Set(), firstLoad = true;

function initSosMap() {
  const c = config?.mapCenter ?? { lat: 6.4255, lng: 101.8253 };
  sosMap = L.map('sos-map').setView([c.lat - 0.15, c.lng - 0.1], 9);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap' }).addTo(sosMap);
  sosLayer = L.layerGroup().addTo(sosMap);
}

async function loadSOS() {
  try {
    const { sos, devices } = await api('/admin/sos?status=' + $('#sos-filter').value);
    renderSOS(sos);
    const w = $('#sos-warn');
    w.hidden = devices >= 2;
    w.innerHTML = devices >= 2 ? '' : `<b>${devices ? 'มีเครื่องรับแจ้งเตือน SOS เพียงเครื่องเดียว' : '⚠️ ยังไม่มีเครื่องใดรับแจ้งเตือน SOS'}</b><br>ควรมีเจ้าหน้าที่อย่างน้อย 2 คนเปิดรับในแท็บ "ระบบ" → รับแจ้งเตือน SOS + ประกาศ บนเครื่องนี้ มิฉะนั้นคำขออาจไม่มีผู้รับเรื่อง`;
    $('#sos-updated').textContent = 'อัปเดต ' + new Date().toLocaleTimeString('th-TH');
    const newOnes = sos.filter((s) => s.status === 'new');
    $('#sos-count').hidden = !newOnes.length;
    $('#sos-count').textContent = newOnes.length;
    const fresh = newOnes.filter((s) => !lastNewIds.has(s.id));
    if (!firstLoad && fresh.length) {
      beep();
      document.title = `(${newOnes.length}) SOS ใหม่ · FLOOD CARE`;
    }
    lastNewIds = new Set(newOnes.map((s) => s.id));
    firstLoad = false;
  } catch (e) {
    $('#sos-updated').textContent = 'โหลดไม่สำเร็จ: ' + e.message;
  }
}

function renderSOS(list) {
  sosLayer.clearLayers();
  const pts = [];
  $('#sos-list').innerHTML = list.length ? list.map((s) => {
    const gmap = s.lat != null ? `https://maps.google.com/?q=${s.lat},${s.lng}` : '';
    return `<div class="card sos-item ${esc(s.status)}" data-id="${esc(s.id)}">
      <h3><span>${s.status === 'new' ? '🆘' : s.status === 'acknowledged' ? '🚤' : s.status === 'resolved' ? '✅' : '⛔'} ${esc(s.name || 'ไม่ระบุชื่อ')} ${s.district ? '· อ.' + esc(s.district) + ' (โดยประมาณ)' : ''}</span>
        <small class="muted">${esc(thTime(s.created_at))}</small></h3>
      ${s.requested_at && Date.parse(s.created_at) - Date.parse(s.requested_at) > 120000 ? `<p class="late">⏱️ ผู้ขอกดส่งเมื่อ ${esc(thTime(s.requested_at))} (มาถึงช้าเพราะไม่มีสัญญาณ)</p>` : ''}
      ${s.status === 'new' && s.escalations ? `<p class="late">🚨 แจ้งเตือนเจ้าหน้าที่ซ้ำแล้ว ${esc(s.escalations)} ครั้ง ยังไม่มีผู้รับเรื่อง</p>` : ''}
      ${s.anonymized_at ? '<p class="muted">ลบข้อมูลส่วนบุคคลแล้วตามกำหนด 90 วัน</p>' : ''}
      <p>${s.phone ? `📞 <a href="tel:${esc(s.phone)}"><b>${esc(s.phone)}</b></a>` : 'ไม่มีเบอร์'} · ${esc(s.people_count || 1)} คน</p>
      <p>${(s.needs || []).map((n) => `<span class="tag">${esc(n)}</span>`).join('')}</p>
      ${s.note ? `<p>📝 ${esc(s.note)}</p>` : ''}
      <p>${gmap ? `📍 <a href="${gmap}" target="_blank" rel="noopener">เปิดแผนที่นำทาง</a> (±${Math.round(s.accuracy_m || 0)} ม.)` : '📍 ไม่มีพิกัด'}</p>
      <p class="muted">สถานะ: ${esc(STATUS_TH[s.status] || s.status)}${s.handled_by ? ' โดย ' + esc(s.handled_by) + ' ' + esc(thTime(s.handled_at)) : ''}</p>
      <div class="actions" ${can('sos_handle') ? '' : 'style="display:none"'}>
        ${s.status !== 'acknowledged' ? `<button class="btn small" data-act="acknowledged">รับเรื่อง</button>` : ''}
        ${s.status !== 'resolved' ? `<button class="btn small" data-act="resolved">ช่วยเหลือแล้ว</button>` : ''}
        ${s.status !== 'invalid' ? `<button class="btn small ghost" data-act="invalid">ไม่ใช่เหตุจริง</button>` : ''}
        ${s.status !== 'new' ? `<button class="btn small ghost" data-act="new">เปิดเรื่องใหม่</button>` : ''}
      </div>
    </div>`;
  }).join('') : '<p class="muted">ไม่มีรายการ</p>';
  for (const s of list) {
    if (s.lat == null) continue;
    const color = s.status === 'new' ? '#c62828' : s.status === 'acknowledged' ? '#ef6c00' : s.status === 'resolved' ? '#2e7d32' : '#90a4ae';
    L.circleMarker([s.lat, s.lng], { radius: 9, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 })
      .bindPopup(`<b>${esc(s.name || 'ไม่ระบุชื่อ')}</b><br>${esc(s.phone || '')}<br>${esc((s.needs || []).join(', '))}<br>${esc(thTime(s.created_at))}`)
      .addTo(sosLayer);
    pts.push([s.lat, s.lng]);
  }
  if (pts.length) sosMap.fitBounds(pts, { maxZoom: 13, padding: [30, 30] });
  $$('#sos-list [data-act]').forEach((b) => (b.onclick = async () => {
    const id = b.closest('[data-id]').dataset.id;
    b.disabled = true;
    try { await api('/admin/sos/' + encodeURIComponent(id), { method: 'PATCH', body: { status: b.dataset.act } }); loadSOS(); }
    catch (e) { alert(e.message); b.disabled = false; }
  }));
}

/* ---------- ประกาศ ---------- */
async function loadAlerts() {
  const { alerts } = await api('/admin/alerts');
  const now = Date.now();
  const canEdit = (a) => can('alert_send') && (['admin', 'province'].includes(me.role) || a.created_by === me.uid);
  $('#alert-list').innerHTML = alerts.length ? alerts.map((a) => {
    const active = !a.expires_at || Date.parse(a.expires_at) > now;
    return `<div class="card alert ${esc(a.level)} ${active ? '' : 'off'}">
      <h3>${esc(a.title)}</h3>${a.message ? `<p>${esc(a.message)}</p>` : ''}
      <div class="meta">${esc(LEVEL_TH[a.level] || a.level)} · ${a.districts.length ? 'อ.' + a.districts.map(esc).join(', ') : 'ทั้งจังหวัด'} · ${esc(thTime(a.created_at))}
        · ${active ? 'แสดงถึง ' + esc(thTime(a.expires_at)) : 'หมดอายุแล้ว'} · ${a.source === 'auto' ? 'อัตโนมัติ' : 'เจ้าหน้าที่'}${a.pushed_at ? ' · ส่ง Push แล้ว' : ''}</div>
      ${active && canEdit(a) ? `<div class="actions" style="margin-top:6px"><button class="btn small ghost" data-expire="${esc(a.id)}">ยุติประกาศ</button></div>` : ''}
    </div>`;
  }).join('') : '<p class="muted">ยังไม่มีประกาศ</p>';
  $$('[data-expire]').forEach((b) => (b.onclick = async () => {
    if (!confirm('ยุติประกาศนี้?')) return;
    await api(`/admin/alerts/${encodeURIComponent(b.dataset.expire)}/expire`, { method: 'POST', body: {} });
    loadAlerts();
  }));
}
async function onAlert(e) {
  e.preventDefault();
  const f = e.target;
  const body = {
    level: f.level.value, title: f.title.value, message: f.message.value, expires_hours: Number(f.expires_hours.value),
    push: f.push.checked, districts: $$('#alert-districts .chip.on').map((b) => b.dataset.v),
  };
  const where = body.districts.length ? 'อ.' + body.districts.join(', ') : 'ทั้งจังหวัด';
  if (!confirm(`ออกประกาศ "${body.title}" (${where})${body.push ? ' และส่งแจ้งเตือนถึงผู้สมัครรับทุกคนในพื้นที่' : ''}?`)) return;
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    await api('/admin/alerts', { method: 'POST', body });
    f.reset();
    $$('#alert-districts .chip').forEach((c) => c.classList.remove('on'));
    loadAlerts();
  } catch (err) { alert(err.message); }
  btn.disabled = false;
}

/* ---------- สายด่วน ---------- */
let hotlines = [];
/* ---------- ทะเบียนสถานศึกษา ---------- */
async function loadSchools() {
  const s = await api('/admin/schools/summary');
  $('#school-summary').textContent = `มีในทะเบียน ${s.total} แห่ง (มีรหัส ${s.with_code}) · นักเรียนรวม ${Number(s.students || 0).toLocaleString('th-TH')} คน`
    + ` · รายงานที่ผูกกับทะเบียนแล้ว ${s.linked_reports}/${s.reports}`
    + (s.gdcatalog ? ` · ดึงสถานศึกษาล่าสุด ${thTime(s.gdcatalog.at)} (ข้อมูลปี ${s.gdcatalog.year})` : ' · ยังไม่เคยดึงสถานศึกษาจาก GD-Catalog')
    + (s.gdcatalog_mosques ? ` · ดึงมัสยิดล่าสุด ${thTime(s.gdcatalog_mosques.at)}` : '')
    + (s.byType && s.byType.length ? ' · แยกประเภท: ' + s.byType.map((t) => `${t.place_type} ${t.n}`).join(', ') : '');
}
function initSchools() {
  $('#school-import').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, out = $('#school-import-result');
    const file = f.file.files[0];
    if (!file) return;
    out.textContent = 'กำลังนำเข้า…';
    try {
      const r = await api('/admin/schools/import', { method: 'POST', body: { csv: await file.text() } });
      out.textContent = `เพิ่ม ${r.added} · ปรับปรุง ${r.updated} · ข้าม ${r.skipped} · ผูกรายงาน ${r.linked}` + (r.errors.length ? ' · ' + r.errors.join(' / ') : '');
      f.reset();
      loadSchools();
    } catch (err) { out.textContent = err.message; }
  };
  $('#school-gdc').onclick = async (e) => {
    const out = $('#school-gdc-result');
    e.target.disabled = true;
    out.textContent = 'กำลังดึงข้อมูล…';
    try {
      const r = await api('/admin/schools/gdcatalog', { method: 'POST', body: {} });
      out.textContent = `ข้อมูลปี ${r.year}: เพิ่ม ${r.added} · ปรับปรุง ${r.updated} · ข้าม ${r.skipped} · ผูกรายงาน ${r.linked}`;
      loadSchools();
    } catch (err) { out.textContent = err.message; }
    e.target.disabled = false;
  };
  $('#mosque-gdc').onclick = async (e) => {
    const out = $('#mosque-gdc-result');
    e.target.disabled = true;
    out.textContent = 'กำลังดึงข้อมูล…';
    try {
      const r = await api('/admin/schools/gdcatalog-mosques', { method: 'POST', body: {} });
      out.textContent = `มัสยิด: เพิ่ม ${r.added} · ปรับปรุง ${r.updated} · ข้าม ${r.skipped} · ผูกรายงาน ${r.linked}`;
      loadSchools();
    } catch (err) { out.textContent = err.message; }
    e.target.disabled = false;
  };
  $('#school-from-reports').onclick = async () => {
    const out = $('#school-from-result');
    out.textContent = 'กำลังสร้าง…';
    try {
      const r = await api('/admin/schools/from-reports', { method: 'POST', body: {} });
      out.textContent = `เพิ่ม ${r.added} แห่ง · ผูกรายงานด้วยรหัส ${r.linked}`;
      loadSchools();
    } catch (err) { out.textContent = err.message; }
  };
}

/* ---------- คำขอลงทะเบียน ---------- */
const ROLE_TH = { reporter: 'ผู้รายงาน', school: 'สถานศึกษา/หน่วยงาน', affiliation: 'สังกัด', district: 'อำเภอ', province: 'จังหวัด' };
async function loadRegs() {
  const { users, affiliations } = await api('/admin/registrations');
  const badge = $('#reg-count');
  badge.textContent = users.length;
  badge.hidden = !users.length;
  const opt = (list, v) => list.map(([k, t]) => `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(t)}</option>`).join('');
  const affs = [['', '-- ไม่ระบุ --'], ...affiliations.map((a) => [a.id, a.short_name || a.id])];
  const dists = [['', '-- ไม่ระบุ --'], ...districts.map((d) => [d.name || d, d.name || d])];
  $('#reg-list').innerHTML = users.map((u) => `<form class="card reg-item" data-id="${esc(u.id)}">
      <h3>${esc(u.fullname)} <small class="muted">LINE: ${esc(u.line_name || '-')} · ${esc(thTime(u.created_at))}</small></h3>
      <p>โทร ${esc(u.phone || '-')}</p>
      <p class="muted">${esc(u.request_note || '')}${u.school_name ? ' · หน่วยงานในทะเบียน: ' + esc(u.school_name) : ''}</p>
      <div class="grid2">
        <label>บทบาท <select name="role">${opt(Object.entries(ROLE_TH), u.role)}</select></label>
        <label>สังกัด <select name="affiliation_id">${opt(affs, u.affiliation_id || '')}</select></label>
        <label>อำเภอ <select name="district">${opt(dists, u.district || '')}</select></label>
        <label>รหัสหน่วยงาน <small class="muted">(จำเป็นเมื่อเป็นสถานศึกษา)</small> <input name="school_code" value="${esc(u.school_code || '')}" maxlength="20" autocomplete="off" placeholder="ค้นได้ในแท็บทะเบียนหน่วยงาน"></label>
      </div>
      <div class="row gap"><button class="btn" data-act="approve">อนุมัติ</button><button class="btn ghost" data-act="reject">ไม่อนุมัติ</button></div>
    </form>`).join('') || '<p class="muted card">ไม่มีคำขอที่รออนุมัติ</p>';
  $$('.reg-item').forEach((f) => (f.onsubmit = (e) => e.preventDefault()));
  $$('.reg-item [data-act]').forEach((b) => (b.onclick = async (e) => {
    e.preventDefault();
    const f = b.closest('form');
    const act = b.dataset.act;
    if (act === 'reject' && !confirm('ไม่อนุมัติคำขอนี้?')) return;
    b.disabled = true;
    try {
      const res = await api('/admin/registrations/' + encodeURIComponent(f.dataset.id), {
        method: 'POST', body: { action: act, role: f.role.value, affiliation_id: f.affiliation_id.value, district: f.district.value, school_code: f.school_code.value.trim() },
      });
      alert((act === 'approve' ? 'อนุมัติแล้ว' : 'บันทึกแล้ว') + (res.notified ? ' · แจ้งผู้ขอทาง LINE แล้ว' : ''));
      loadRegs();
    } catch (err) { alert(err.message); b.disabled = false; }
  }));
}

async function loadHotlines() {
  ({ hotlines } = await api('/admin/hotlines'));
  $('#hotline-rows').innerHTML = hotlines.map((h) => `<tr class="${h.active ? '' : 'off'}">
    <td>${esc(h.name)}</td><td>${esc(h.phone)}</td><td>${esc(h.district || '-')}</td><td>${esc(h.category || '')}</td>
    <td class="act"><button class="btn small ghost" data-edit="${esc(h.id)}">แก้ไข</button> <button class="btn small ghost" data-del="${esc(h.id)}">ลบ</button></td></tr>`).join('');
  $$('[data-edit]').forEach((b) => (b.onclick = () => {
    const h = hotlines.find((x) => x.id === b.dataset.edit);
    const f = $('#hotline-form');
    for (const k of ['id', 'name', 'phone', 'category', 'sort_order']) f[k].value = h[k] ?? '';
    f.district.value = h.district || '';
    f.active.checked = !!h.active;
    f.scrollIntoView({ behavior: 'smooth' });
  }));
  $$('[data-del]').forEach((b) => (b.onclick = async () => {
    if (!confirm('ลบสายด่วนนี้?')) return;
    await api('/admin/hotlines/' + encodeURIComponent(b.dataset.del), { method: 'DELETE' });
    loadHotlines();
  }));
}
async function onHotline(e) {
  e.preventDefault();
  const f = e.target;
  try {
    await api('/admin/hotlines', { method: 'POST', body: {
      id: f.id.value || undefined, name: f.name.value, phone: f.phone.value, district: f.district.value,
      category: f.category.value, sort_order: Number(f.sort_order.value), active: f.active.checked,
    } });
    f.reset();
    f.id.value = '';
    loadHotlines();
  } catch (err) { alert(err.message); }
}

/* ---------- ศูนย์พักพิง ---------- */
const SH_STATUS = { open: 'เปิดรับ', full: 'เต็ม', standby: 'เตรียมพร้อม', closed: 'ปิด' };
let shelters = [];
async function loadShelters() {
  ({ shelters } = await api('/admin/shelters'));
  $('#shelter-rows').innerHTML = shelters.map((h) => `<tr class="${h.active ? '' : 'off'}">
    <td>${esc(h.name)}${h.code ? ` <small class="muted">${esc(h.code)}</small>` : ''}</td><td>${esc(h.district || '-')}</td><td>${esc(SH_STATUS[h.status] || h.status)}</td>
    <td>${h.occupancy != null ? esc(h.occupancy) + '/' : ''}${h.capacity != null ? esc(h.capacity) : '-'}</td>
    <td>${h.lat != null ? '✓' : '<span class="muted">ไม่มี</span>'}</td>
    <td class="act"><button class="btn small ghost" data-sedit="${esc(h.id)}">แก้ไข</button> <button class="btn small ghost" data-sdel="${esc(h.id)}">ลบ</button></td></tr>`).join('')
    || '<tr><td colspan="6" class="muted">ยังไม่มีศูนย์พักพิง</td></tr>';
  $$('[data-sedit]').forEach((b) => (b.onclick = () => {
    const h = shelters.find((x) => x.id === b.dataset.sedit);
    const f = $('#shelter-form');
    for (const k of ['id', 'name', 'subdistrict', 'address', 'capacity', 'occupancy', 'phone', 'facilities', 'note', 'sort_order']) f[k].value = h[k] ?? '';
    f.status.value = h.status || 'standby';
    f.district.value = h.district || '';
    f.latlng.value = h.lat != null ? h.lat + ', ' + h.lng : '';
    f.active.checked = !!h.active;
    f.scrollIntoView({ behavior: 'smooth' });
  }));
  $$('[data-sdel]').forEach((b) => (b.onclick = async () => {
    if (!confirm('ลบศูนย์พักพิงนี้?')) return;
    await api('/admin/shelters/' + encodeURIComponent(b.dataset.sdel), { method: 'DELETE' });
    loadShelters();
  }));
}
async function onShelter(e) {
  e.preventDefault();
  const f = e.target;
  const [lat, lng] = f.latlng.value.split(/[,\s]+/).filter(Boolean);
  try {
    await api('/admin/shelters', { method: 'POST', body: {
      id: f.id.value || undefined, name: f.name.value, status: f.status.value, district: f.district.value,
      subdistrict: f.subdistrict.value, address: f.address.value, lat, lng, capacity: f.capacity.value, occupancy: f.occupancy.value,
      phone: f.phone.value, facilities: f.facilities.value, note: f.note.value, sort_order: f.sort_order.value, active: f.active.checked,
    } });
    f.reset();
    f.id.value = '';
    loadShelters();
  } catch (err) { alert(err.message); }
}
async function importShelters() {
  const msg = $('#shelter-import-msg');
  msg.textContent = 'กำลังนำเข้า…';
  try {
    const r = await api('/admin/shelters/import', { method: 'POST', body: { csv: $('#shelter-csv').value } });
    msg.textContent = `เพิ่ม ${r.added} · ปรับปรุง ${r.updated}` + (r.errors.length ? ` · ข้าม ${r.errors.length}: ${r.errors.join('; ')}` : '') +
      (r.unknownHeads.length ? ` · ไม่รู้จักคอลัมน์: ${r.unknownHeads.join(', ')}` : '');
    loadShelters();
  } catch (err) { msg.textContent = err.message; }
}

/* ---------- ระบบ ---------- */
async function loadOverview() {
  try {
    const o = await api('/admin/overview');
    const lr = o.last_refresh;
    $('#overview').innerHTML = `
      <p>ผู้รับแจ้งเตือน: <b>${o.subscriptions?.n ?? 0}</b> เครื่อง (เจ้าหน้าที่ ${o.subscriptions?.staff ?? 0})</p>
      <p>SOS ที่ยังไม่ปิด: <b>${o.sos_open}</b> · เครื่องที่รับแจ้ง SOS: <b>${o.sos_devices}</b>${o.sos_devices < 2 ? ' ⚠️ ควรมีอย่างน้อย 2 เครื่อง' : ''}</p>
      <p>ข้อมูลน้ำสำหรับเตือนอัตโนมัติ: ${o.thaiwater_at ? esc(thTime(o.thaiwater_at)) + (Date.now() - Date.parse(o.thaiwater_at) > 3600e3 ? ' ⚠️ ขาดการส่งเกิน 1 ชั่วโมง ตรวจ trigger relayThaiWater ใน Apps Script' : ' ✓') : '⚠️ ยังไม่ได้รับ ต้องติดตั้ง ThaiWaterRelay.gs ใน Apps Script'}</p>
      <p>ดึงข้อมูลล่าสุด: ${lr ? esc(thTime(lr.at)) + ' · เรดาร์ ' + esc(lr.radar || '-') : '-'}</p>
      <p>การส่ง Push ล่าสุด:</p>
      <table class="tbl"><tr><th>เวลา</th><th>ประเภท</th><th>สถานะ</th><th>ส่งได้</th><th>ล้มเหลว</th><th>ลบทิ้ง</th></tr>
      ${o.push_jobs.map((j) => `<tr><td>${esc(thTime(j.created_at))}</td><td>${esc(j.kind)}</td><td>${esc(j.status)}</td><td>${j.sent}</td><td>${j.failed}</td><td>${j.removed}</td></tr>`).join('') || '<tr><td colspan="6">-</td></tr>'}
      </table>`;
    $('#auto-alerts').checked = o.settings.auto_alerts !== 'off';
    fillAbout(o.settings.about);
  } catch (e) {
    $('#overview').textContent = e.message;
  }
  renderStaffPush();
}

/* ---------- แบบประเมินความพึงพอใจ ---------- */
async function loadSurvey() {
  const [s, d] = await Promise.all([fetch('/api/survey/summary').then((r) => r.json()), api('/admin/survey?limit=300')]);
  const f2 = (v) => (v == null ? '-' : Number(v).toFixed(2));
  $('#survey-sum').innerHTML = s.n
    ? `<p><b style="font-size:1.6rem">${f2(s.overall)}</b> / 5 · ผู้ประเมิน ${s.n} คน (30 วันล่าสุด ${s.last30}) · มีข้อเสนอแนะ ${s.comments} ราย</p>` +
      '<table><tr><th>ด้าน</th><th>เฉลี่ย</th></tr>' + s.items.map((i) => `<tr><td>${esc(i.text)}</td><td>${f2(i.avg)}</td></tr>`).join('') + '</table>' +
      '<p>คะแนนโดยรวม: ' + [5, 4, 3, 2, 1].map((k) => `${k}★ = ${s.distribution[k] || 0}`).join(' · ') + '</p>' +
      '<p>กลุ่มผู้ตอบ: ' + s.groups.map((g) => `${esc(g.group)} ${g.n} (เฉลี่ย ${f2(g.avg)})`).join(' · ') + '</p>'
    : 'ยังไม่มีผู้ประเมิน';
  $('#survey-list').innerHTML = d.rows.length ? d.rows.map((r) => `<div class="card" style="margin:8px 0">
    <div class="meta">${esc(thTime(r.at))} · ${esc(r.grp || 'ไม่ระบุกลุ่ม')} · โดยรวม ${r.overall}★ · ด้าน ${[r.q1, r.q2, r.q3, r.q4, r.q5].map((x) => x ?? '-').join('/')}` +
    `${r.username ? ' · ผู้ตอบ: ' + esc(r.fullname || r.username) : ''}${r.line_user_id ? ' · LINE ' + esc(r.line_user_id) : ''}</div>` +
    `${r.comment ? `<p>${esc(r.comment)}</p>` : '<p class="muted">(ไม่มีข้อเสนอแนะ)</p>'}</div>`).join('') : '<p class="muted">ยังไม่มีข้อมูล</p>';
}

/* ---------- การ์ดเกี่ยวกับระบบ ---------- */
async function fillAbout(raw) {
  let a = null;
  try { a = raw ? JSON.parse(raw) : null; } catch {}
  if (!a) { try { a = (await fetch('/api/config').then((r) => r.json())).about; } catch {} }
  if (!a) return;
  const f = $('#about-form');
  for (const k of ['org', 'contact_text', 'contact_label', 'contact_url', 'support_text', 'support_label', 'support_url', 'source_url']) f.elements[k].value = a[k] || '';
  f.elements.support_on.checked = a.support_on !== false;
}
async function saveAbout(e) {
  e.preventDefault();
  const f = e.target, body = {};
  for (const k of ['org', 'contact_text', 'contact_label', 'contact_url', 'support_text', 'support_label', 'support_url', 'source_url']) body[k] = f.elements[k].value;
  body.support_on = f.elements.support_on.checked;
  try {
    const r = await api('/admin/settings/about', { method: 'PUT', body });
    fillAbout(JSON.stringify(r.about));
    const dropped = ['contact_url', 'support_url', 'source_url'].filter((k) => body[k].trim() && !r.about[k]);
    $('#about-saved').textContent = '✓ บันทึกแล้ว ' + new Date().toLocaleTimeString('th-TH') + (dropped.length ? ' · ลิงก์บางช่องไม่ถูกต้องจึงไม่บันทึก' : '');
  } catch (err) { alert(err.message); }
}

function b64ToBytes(s) {
  const p = '='.repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob((s + p).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}
async function renderStaffPush() {
  const el = $('#staff-push');
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) { el.textContent = 'เบราว์เซอร์นี้ไม่รองรับ (iPhone ต้องติดตั้งแอปลงหน้าจอก่อน)'; return; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  el.textContent = sub ? '🔔 เครื่องนี้สมัครรับแจ้งเตือนแล้ว (กดปุ่มอีกครั้งเพื่อผูกกับบัญชีและเปิดรับ SOS)' : '🔕 เครื่องนี้ยังไม่ได้สมัครรับแจ้งเตือน';
}
async function staffPushOn() {
  try {
    if (await Notification.requestPermission() !== 'granted') throw new Error('ไม่ได้รับอนุญาตให้แจ้งเตือน');
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(config.vapidPublicKey) }));
    await api('/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), prefs: { alerts: true, sos: true, districts: [] } } });
    alert('เปิดรับแจ้งเตือน SOS และประกาศบนเครื่องนี้แล้ว');
  } catch (e) { alert('ไม่สำเร็จ: ' + e.message); }
  renderStaffPush();
}

/* ---------- เริ่มต้น ---------- */
let poll = null;
async function start(user) {
  me = user;
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#logout').hidden = false;
  $('#who').textContent = `${me.fullname} · ${me.role}${me.district ? ' · อ.' + me.district : ''}`;
  applyRoles();
  if (!sosMap) initSosMap();
  const first = $$('.tabs [data-tab]').find((b) => !b.hidden && !b.disabled);
  if (first) showTab(first.dataset.tab);
  if (me.role === 'admin') loadRegs().catch(() => {}); // แสดงจำนวนคำขอรออนุมัติบนแท็บ
  clearInterval(poll);
  if (can('sos_view')) poll = setInterval(loadSOS, 20000); // ทุกแท็บ และแม้พับหน้าต่างไว้: ต้องได้ยินเสียงเมื่อมี SOS ใหม่
}

async function main() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  [config, { districts }] = await Promise.all([api('/config'), api('/districts')]);
  $('#alert-districts').innerHTML = districts.map((d) => `<button type="button" class="chip" data-v="${esc(d)}">${esc(d)}</button>`).join('');
  $$('#alert-districts .chip').forEach((b) => (b.onclick = () => b.classList.toggle('on')));
  $('#hotline-district-sel').innerHTML += districts.map((d) => `<option>${esc(d)}</option>`).join('');
  $('#shelter-district-sel').innerHTML += districts.map((d) => `<option>${esc(d)}</option>`).join('');

  window.fcLogin?.enhance($('#login-form'), 'input[name=username]', 'input[name=password]');
  $('#login-form').onsubmit = onLogin;
  initSchools();
  $('#logout').onclick = async () => {
    await api('/auth/logout', { method: 'POST', body: {} }).catch(() => {});
    localStorage.removeItem('flood_token');
    clearInterval(poll);
    showLogin();
  };
  $$('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  $('#sos-filter').onchange = loadSOS;
  $('#sos-reload').onclick = loadSOS;
  $('#alert-form').onsubmit = onAlert;
  $('#hotline-form').onsubmit = onHotline;
  $('#staff-push-on').onclick = staffPushOn;
  $('#push-test').onclick = async () => { try { await api('/admin/push/test', { method: 'POST', body: {} }); alert('ส่งแล้ว ตรวจดูการแจ้งเตือนบนเครื่องนี้'); } catch (e) { alert(e.message); } };
  $('#about-form').onsubmit = saveAbout;
  $('#shelter-form').onsubmit = onShelter;
  $('#shelter-import').onclick = importShelters;
  $('#auto-alerts').onchange = async (e) => { await api('/admin/settings/auto_alerts', { method: 'PUT', body: { value: e.target.checked ? 'on' : 'off' } }); };
  $('#refresh-now').onclick = async () => { const r = await api('/admin/refresh', { method: 'POST', body: {} }); alert(JSON.stringify(r)); loadOverview(); };
  $('#pw-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('/auth/password', { method: 'POST', body: { old_password: e.target.old_password.value, new_password: e.target.new_password.value } });
      if (r.token) localStorage.setItem('flood_token', r.token);
      e.target.reset();
      alert('เปลี่ยนรหัสผ่านแล้ว');
    }
    catch (err) { alert(err.message); }
  };

  try {
    const r = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (r.ok) await start((await r.json()).user);
    else showLogin();
  } catch { showLogin(); }
}
main();
