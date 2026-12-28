/* NARAPEO FLOOD CARE — แอปฝั่งผู้ใช้ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get: (k, d = null) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

/** บันทึกอัตโนมัติขณะพิมพ์ (หน่วง 600 ms) และแสดงสถานะใน #me-status */
const autosave = { timers: {}, pending: 0 };
function setSaveStatus(state, text) {
  const el = $('#me-status');
  if (!el) return;
  el.dataset.state = state;
  el.textContent = text;
}
function bindAutosave(id, key) {
  const input = document.getElementById(id);
  if (!input) return;
  const save = () => {
    if (autosave.timers[id]) { clearTimeout(autosave.timers[id]); autosave.timers[id] = null; autosave.pending--; }
    const ok = store.set(key, input.value.trim());
    if (autosave.pending > 0) return;   // ช่องอื่นยังรอบันทึก
    const t = new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setSaveStatus(ok ? 'saved' : 'error', ok ? `✓ บันทึกอัตโนมัติแล้ว ${t} น.` : '⚠ บันทึกไม่สำเร็จ (เบราว์เซอร์ไม่อนุญาตให้เก็บข้อมูล)');
  };
  input.addEventListener('input', () => {
    if (!autosave.timers[id]) autosave.pending++;
    else clearTimeout(autosave.timers[id]);
    setSaveStatus('saving', 'กำลังบันทึก…');
    autosave.timers[id] = setTimeout(save, 600);
  });
  input.addEventListener('change', () => { if (autosave.timers[id]) save(); });   // ออกจากช่อง → บันทึกทันที
}
const TW = 'https://api-v3.thaiwater.net/api/v1/thaiwater30/public';
const PROVINCE_CODE = '96';
const NEEDS = ['อพยพ', 'ติดอยู่ในบ้าน', 'ผู้ป่วย/ผู้สูงอายุ', 'เด็กเล็ก', 'อาหาร/น้ำดื่ม', 'ยารักษาโรค', 'ไฟฟ้าดูด/ไฟไหม้', 'ดินถล่ม'];
const LEVEL_TH = { info: 'ข่าวสาร', watch: 'เฝ้าระวัง', warning: 'เตือนภัย', severe: 'อันตราย' };

const state = { config: null, snapshot: store.get('snapshot'), water: store.get('tw:water'), rain: store.get('tw:rain'), districts: [] };

function thTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (!isFinite(m)) return '';
  if (m < 1) return 'เมื่อสักครู่';
  if (m < 60) return `${m} นาทีที่แล้ว`;
  if (m < 1440) return `${Math.round(m / 60)} ชม.ที่แล้ว`;
  return thTime(iso);
}
const pctClass = (p) => (p == null ? '' : p >= 100 ? 'lv-5' : p >= 90 ? 'lv-4' : p >= 70 ? 'lv-3' : 'lv-2');
const pctColor = (p) => (p == null ? '#90a4ae' : p >= 100 ? '#c62828' : p >= 90 ? '#ef6c00' : p >= 70 ? '#f9a825' : '#2e7d32');

/* ---------------- ข้อมูล ---------------- */

async function getJSON(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(res.status);
  return res.json();
}

async function loadSnapshot() {
  try {
    state.snapshot = await getJSON('/api/snapshot');
    store.set('snapshot', state.snapshot);
  } catch {
    /* ใช้ข้อมูลที่เก็บไว้ */
  }
  renderAlerts();
  renderHotlines();
}

const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : null; };

/** ดึงจาก ThaiWater โดยตรงจากเบราว์เซอร์ (เก็บไว้ 10 นาที) */
async function loadThaiWater(force = false) {
  const fresh = (d) => d && Date.now() - d.fetched < 10 * 60 * 1000;
  const jobs = [];
  if (force || !fresh(state.water)) {
    jobs.push(
      getJSON(`${TW}/waterlevel_load?province_code=${PROVINCE_CODE}`).then((j) => {
        const rows = j?.waterlevel_data?.data ?? [];
        state.water = {
          fetched: Date.now(),
          stations: rows.filter((x) => x?.geocode?.province_code === PROVINCE_CODE && x.station).map((x) => ({
            id: x.station.id, name: x.station.tele_station_name?.th, district: x.geocode.amphoe_name?.th,
            subdistrict: x.geocode.tumbon_name?.th, river: x.river_name, lat: x.station.tele_station_lat, lng: x.station.tele_station_long,
            time: x.waterlevel_datetime, msl: num(x.waterlevel_msl), prev: num(x.waterlevel_msl_previous), pct: num(x.storage_percent),
            diff: num(x.diff_wl_bank), diffText: x.diff_wl_bank_text, agency: x.agency?.agency_shortname?.th,
          })),
        };
        store.set('tw:water', state.water);
      })
    );
  }
  if (force || !fresh(state.rain)) {
    jobs.push(
      getJSON(`${TW}/rain_24h?province_code=${PROVINCE_CODE}`).then((j) => {
        const rows = j?.data ?? [];
        state.rain = {
          fetched: Date.now(),
          stations: rows.filter((x) => x?.geocode?.province_code === PROVINCE_CODE && x.station).map((x) => ({
            id: x.station.id, name: x.station.tele_station_name?.th, district: x.geocode.amphoe_name?.th,
            lat: x.station.tele_station_lat, lng: x.station.tele_station_long, time: x.rainfall_datetime,
            r24: num(x.rain_24h), r1: num(x.rain_1h), agency: x.agency?.agency_shortname?.th,
          })),
        };
        store.set('tw:rain', state.rain);
      })
    );
  }
  await Promise.allSettled(jobs);
  renderWater();
  renderRain();
  if (map) drawLayers();
}

/* ---------------- หน้าหลัก ---------------- */

const LEVEL_ICON = { severe: '🔴', warning: '🟠', watch: '🟡', info: 'ℹ️' };
const LEVEL_RANK = { severe: 4, warning: 3, watch: 2, info: 1 };

/** ประกาศเตือนภัย → ข้อความวิ่งบนสุดของเมนูสถานการณ์ (แตะป้ายเพื่อดูรายละเอียด) */
function renderTicker(list) {
  const box = $('#alert-ticker'), track = $('#ticker-track');
  if (!box || !track) return;
  if (!state.snapshot) { box.dataset.level = 'none'; track.innerHTML = '<span>ยังไม่มีข้อมูลประกาศ (ต้องเชื่อมต่ออินเทอร์เน็ตครั้งแรก)</span>'; track.classList.remove('run'); return; }
  if (!list.length) { box.dataset.level = 'none'; track.innerHTML = '<span>✅ ไม่มีประกาศเตือนภัยในขณะนี้</span>'; track.classList.remove('run'); return; }
  box.dataset.level = list.reduce((m, a) => ((LEVEL_RANK[a.level] || 0) > (LEVEL_RANK[m] || 0) ? a.level : m), 'info');
  const items = list.map((a) => `<span class="t-item">${LEVEL_ICON[a.level] || 'ℹ️'} <b>${esc(a.title)}</b>` +
    `${a.message ? ' — ' + esc(a.message) : ''} <small>(${a.districts?.length ? 'อ.' + a.districts.map(esc).join(', ') : 'ทั้งจังหวัด'} · ${esc(thTime(a.created_at))})</small></span>`).join('<span class="t-sep">•</span>');
  // ใส่ 2 ชุดต่อกันเพื่อให้วิ่งวนต่อเนื่อง (ชุดที่ 2 ซ่อนจากโปรแกรมอ่านหน้าจอ)
  track.innerHTML = `<span class="t-set">${items}</span><span class="t-set" aria-hidden="true">${items}</span>`;
  track.classList.add('run');
  const w = track.firstElementChild.scrollWidth;
  track.style.setProperty('--ticker-dur', Math.max(15, Math.round(w / 60)) + 's');   // ~60 px/วินาที
}

function renderAlerts() {
  const el = $('#alerts');
  const list = state.snapshot?.alerts ?? [];
  renderTicker(list);
  if (!state.snapshot) { el.innerHTML = '<p class="muted">ยังไม่มีข้อมูล (ต้องเชื่อมต่ออินเทอร์เน็ตครั้งแรก)</p>'; return; }
  if (!list.length) { el.innerHTML = '<div class="card"><p class="muted" style="margin:0">ไม่มีประกาศเตือนภัยในขณะนี้</p></div>'; return; }
  el.innerHTML = list.map((a) => `
    <div class="card alert ${esc(a.level)}">
      <h3>${a.level === 'severe' ? '🔴' : a.level === 'warning' ? '🟠' : a.level === 'watch' ? '🟡' : 'ℹ️'} ${esc(a.title)}</h3>
      ${a.message ? `<p>${esc(a.message)}</p>` : ''}
      <div class="meta">${esc(LEVEL_TH[a.level] || a.level)} · ${a.districts?.length ? 'อ.' + a.districts.map(esc).join(', ') : 'ทั้งจังหวัด'} · ${esc(thTime(a.created_at))}${a.source === 'auto' ? ' · อัตโนมัติ' : ''}</div>
    </div>`).join('');
}

function renderWater() {
  const st = state.water?.stations ?? [];
  $('#water-time').textContent = state.water ? `(ดึงข้อมูล ${ago(state.water.fetched)})` : '';
  if (!st.length) {
    $('#water-summary').innerHTML = '';
    $('#water-top').innerHTML = '<p class="muted">ยังโหลดข้อมูลระดับน้ำไม่ได้</p>';
    return;
  }
  const over = st.filter((s) => s.pct >= 100).length;
  const near = st.filter((s) => s.pct >= 90 && s.pct < 100).length;
  $('#water-summary').innerHTML = `
    <div class="stat red"><b>${over}</b><span>ล้นตลิ่ง</span></div>
    <div class="stat orange"><b>${near}</b><span>ใกล้ล้นตลิ่ง</span></div>
    <div class="stat"><b>${st.length}</b><span>สถานีทั้งหมด</span></div>`;
  const top = st.filter((s) => s.pct != null).sort((a, b) => b.pct - a.pct).slice(0, 6);
  $('#water-top').innerHTML = `<ul class="list">${top.map((s) => {
    const trend = s.msl != null && s.prev != null ? (s.msl > s.prev ? ' ▲' : s.msl < s.prev ? ' ▼' : '') : '';
    return `<li><div>${esc(s.name)}<small>อ.${esc(s.district)} · ${esc(s.river || '')} · ${esc(s.time)}</small></div>
      <span class="pct ${pctClass(s.pct)}">${s.pct.toFixed(0)}%${trend}</span></li>`;
  }).join('')}</ul>`;
}

function renderRain() {
  const st = state.rain?.stations ?? [];
  $('#rain-time').textContent = state.rain ? `(ดึงข้อมูล ${ago(state.rain.fetched)})` : '';
  const top = st.filter((s) => s.r24 > 0).sort((a, b) => b.r24 - a.r24).slice(0, 6);
  $('#rain-top').innerHTML = top.length
    ? `<ul class="list">${top.map((s) => `<li><div>${esc(s.name)}<small>อ.${esc(s.district)} · ${esc(s.time)}</small></div>
        <span class="pct ${s.r24 > 90 ? 'lv-5' : s.r24 > 35 ? 'lv-4' : ''}">${s.r24} มม.</span></li>`).join('')}</ul>`
    : `<p class="muted">${st.length ? 'ไม่มีฝนใน 24 ชม.' : 'ยังโหลดข้อมูลฝนไม่ได้'}</p>`;
}

/* ---------------- แผนที่ ---------------- */
let map, waterLayer, rainLayer, floodLayer, meLayer, meMarker, meCircle;

/* หมุดรูปคน = ตำแหน่งปัจจุบันของผู้ใช้ */
const PERSON_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="6" r="3.4" fill="#fff"/>' +
  '<path d="M7.2 21v-6.2H5.8v-4.3c0-1.5 1.2-2.7 2.7-2.7h7c1.5 0 2.7 1.2 2.7 2.7v4.3h-1.4V21z" fill="#fff"/></svg>';
function personIcon() {
  return L.divIcon({ className: 'me-pin', html: '<span class="me-pulse"></span><span class="me-body">' + PERSON_SVG + '</span>', iconSize: [40, 48], iconAnchor: [20, 46], popupAnchor: [0, -42] });
}
function mePopup(acc) {
  return '<b>📍 ตำแหน่งปัจจุบันของคุณ</b>' + (acc ? '<br><small>ความแม่นยำประมาณ ±' + Math.round(acc).toLocaleString('th-TH') + ' ม.</small>' : '');
}

function initMap() {
  if (map) { setTimeout(() => map.invalidateSize(), 50); return; }
  const c = state.config?.mapCenter ?? { lat: 6.4255, lng: 101.8253 };
  map = L.map('map', { zoomControl: true }).setView([c.lat - 0.15, c.lng - 0.1], 9);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '&copy; OpenStreetMap · ข้อมูลน้ำ: ThaiWater สสน.',
  }).addTo(map);
  floodLayer = L.layerGroup().addTo(map);
  waterLayer = L.layerGroup().addTo(map);
  rainLayer = L.layerGroup().addTo(map);
  $('#lyr-flood').onchange = (e) => (e.target.checked ? floodLayer.addTo(map) : floodLayer.remove());
  $('#lyr-water').onchange = (e) => (e.target.checked ? waterLayer.addTo(map) : waterLayer.remove());
  $('#lyr-rain').onchange = (e) => (e.target.checked ? rainLayer.addTo(map) : rainLayer.remove());
  // ตำแหน่งของฉัน: ชั้นข้อมูลแยก อยู่บนสุด (pane สูงกว่าหมุดอื่น) เปิดอัตโนมัติเมื่อโหลดแผนที่
  map.createPane('me').style.zIndex = 690;
  meLayer = L.layerGroup().addTo(map);
  $('#lyr-me').onchange = (e) => { if (e.target.checked) { meLayer.addTo(map); locateMe(false); } else meLayer.remove(); };
  $('#locate').onclick = () => {
    const cb = $('#lyr-me');
    if (!cb.checked) { cb.checked = true; meLayer.addTo(map); }
    locateMe(true);
  };
  if ($('#lyr-me').checked) locateMe(false);
  drawLayers();
  setTimeout(() => map.invalidateSize(), 50);
}

/** หาตำแหน่งแล้วปักหมุดรูปคน · byUser = กดปุ่มเอง (ซูมเข้า + เปิด popup + แจ้งเมื่อผิดพลาด) */
function locateMe(byUser) {
  if (!navigator.geolocation) { if (byUser) alert('อุปกรณ์นี้ไม่รองรับการระบุตำแหน่ง'); return; }
  const b = $('#locate'), label = '📍 ตำแหน่งของฉัน';
  b.disabled = true; b.textContent = '📍 กำลังหา…';
  navigator.geolocation.getCurrentPosition(
    (p) => {
      b.disabled = false; b.textContent = label;
      const ll = [p.coords.latitude, p.coords.longitude], acc = p.coords.accuracy;
      if (meMarker) meMarker.setLatLng(ll).setPopupContent(mePopup(acc));
      else meMarker = L.marker(ll, { icon: personIcon(), pane: 'me', zIndexOffset: 10000, title: 'ตำแหน่งปัจจุบันของคุณ', keyboard: true }).addTo(meLayer).bindPopup(mePopup(acc));
      if (acc && acc < 5000) {
        if (meCircle) meCircle.setLatLng(ll).setRadius(acc);
        else meCircle = L.circle(ll, { radius: acc, color: '#d32f2f', weight: 1, fillColor: '#d32f2f', fillOpacity: 0.1, interactive: false }).addTo(meLayer);
      }
      if (byUser) { map.setView(ll, 13); meMarker.openPopup(); }
    },
    () => { b.disabled = false; b.textContent = label; if (byUser) alert('ไม่สามารถระบุตำแหน่งได้ กรุณาอนุญาตการเข้าถึงตำแหน่ง'); },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
  );
}

/* ---------------- ศูนย์พักพิง (เมนู ช่วยเหลือ) ---------------- */
const SH = { map: null, layer: null, markers: {}, me: null, loadedAt: 0, show: 30 };
const SH_STATUS = { open: ['เปิดรับ', '#2e7d32'], full: ['เต็ม', '#c62828'], standby: ['เตรียมพร้อม', '#f9a825'], closed: ['ปิด', '#78909c'] };

function distKm(a, b) {
  const R = 6371, r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r, dLng = (b[1] - a[1]) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function initShelterMap() {
  if (SH.map) { setTimeout(() => SH.map.invalidateSize(), 50); return; }
  const c = state.config?.mapCenter ?? { lat: 6.4255, lng: 101.8253 };
  SH.map = L.map('shelter-map', { zoomControl: true }).setView([c.lat - 0.15, c.lng - 0.1], 9);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '&copy; OpenStreetMap' }).addTo(SH.map);
  SH.layer = L.layerGroup().addTo(SH.map);
  setTimeout(() => SH.map.invalidateSize(), 50);
}

async function loadShelters(force) {
  initShelterMap();
  if (!state.shelters) state.shelters = store.get('shelters');
  if (state.shelters) renderShelters();
  if (!force && Date.now() - SH.loadedAt < 60000) return;
  try {
    const res = await getJSON('/api/shelters');
    state.shelters = res.shelters || [];
    $('#shelter-src').textContent = res.source ? 'ที่มาข้อมูล: ' + res.source + ' · สถานะการเปิดศูนย์ปรับปรุงโดยเจ้าหน้าที่' : '';
    store.set('shelters', state.shelters);
    SH.loadedAt = Date.now();
    const sel = $('#shelter-district'), cur = sel.value;
    const ds = [...new Set(state.shelters.map((x) => x.district).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'th'));
    sel.innerHTML = '<option value="">ทุกอำเภอ</option>' + ds.map((d) => `<option>${esc(d)}</option>`).join('');
    sel.value = ds.includes(cur) ? cur : '';
    renderShelters();
  } catch {
    if (!state.shelters) $('#shelter-list').innerHTML = '<li class="muted">โหลดรายชื่อศูนย์พักพิงไม่ได้ กรุณาตรวจสอบการเชื่อมต่อ</li>';
  }
}

function renderShelters() {
  const all = state.shelters || [];
  const d = $('#shelter-district').value, openOnly = $('#shelter-open-only').checked;
  let list = all.filter((x) => (!d || x.district === d) && (!openOnly || x.status === 'open'));
  if (SH.me) {
    list = list.map((x) => ({ ...x, km: x.lat != null ? distKm(SH.me, [x.lat, x.lng]) : null }))
      .sort((a, b) => (a.km ?? 1e9) - (b.km ?? 1e9));
  }
  const nOpen = all.filter((x) => x.status === 'open').length;
  $('#shelter-count').textContent = all.length ? `(${all.length} แห่ง · เปิดรับ ${nOpen})` : '';
  const shown = list.slice(0, SH.show);
  $('#shelter-list').innerHTML = list.length ? shown.map((x) => {
    const st = SH_STATUS[x.status] || SH_STATUS.standby;
    const cap = x.capacity != null ? (x.occupancy != null ? `${fmt(x.occupancy)}/${fmt(x.capacity)} คน` : `รองรับ ${fmt(x.capacity)} คน`) : '';
    const nav = x.lat != null ? `https://www.google.com/maps/dir/?api=1&destination=${x.lat},${x.lng}` : '';
    const tels = String(x.phone || '').split(/[,\s]+/).filter((p) => /^[0-9+\-]{3,}$/.test(p));
    return `<li><details data-id="${esc(x.id)}">
      <summary>
        <span class="sh-main"><b>${esc(x.name)}</b>
          <small class="muted">${x.district ? 'อ.' + esc(x.district) : ''}${x.subdistrict ? ' ต.' + esc(x.subdistrict) : ''}${cap ? ' · ' + cap : ''}${x.km != null ? ' · ' + x.km.toFixed(1) + ' กม.' : ''}</small></span>
        <span class="sh-st" style="background:${st[1]}">${st[0]}</span>
      </summary>
      <div class="sh-body">
        ${x.address ? `<p>📍 ${esc(x.address)}</p>` : ''}
        ${x.facilities ? `<p>🧺 ${esc(x.facilities)}</p>` : ''}
        ${x.note ? `<p>ℹ️ ${esc(x.note)}</p>` : ''}
        ${x.code ? `<p class="muted"><small>รหัส ปภ. ${esc(x.code)}</small></p>` : ''}
        <p class="muted"><small>ปรับปรุงข้อมูล ${esc(thTime(x.updated_at))}</small></p>
        <div class="sh-actions">
          ${tels.map((p) => `<a class="btn small" href="tel:${esc(p)}">📞 ${esc(p)}</a>`).join('')}
          ${x.lat != null ? `<button type="button" class="btn small ghost" data-shmap="${esc(x.id)}">🗺️ ดูบนแผนที่</button>
            <a class="btn small ghost" href="${nav}" target="_blank" rel="noopener">🧭 นำทาง</a>` : '<span class="muted"><small>ยังไม่มีพิกัด</small></span>'}
        </div>
      </div></details></li>`;
  }).join('') + (list.length > shown.length ? `<li class="sh-more"><button type="button" class="btn ghost" id="shelter-more">แสดงเพิ่ม (เหลือ ${fmt(list.length - shown.length)} แห่ง)</button></li>` : '') : `<li class="muted">${all.length ? 'ไม่พบศูนย์พักพิงตามเงื่อนไข' : 'ยังไม่มีข้อมูลศูนย์พักพิง (เจ้าหน้าที่กำลังรวบรวม) · ติดต่อสายด่วน ปภ. 1784'}</li>`;
  $$('[data-shmap]').forEach((b) => (b.onclick = () => focusShelter(b.dataset.shmap)));
  const more = $('#shelter-more');
  if (more) more.onclick = () => { SH.show += 30; renderShelters(); };
  drawShelterMarkers(list);
}

function drawShelterMarkers(list) {
  if (!SH.map) return;
  SH.layer.clearLayers();
  SH.markers = {};
  const pts = [], dense = list.length > 40;
  for (const x of list) {
    if (x.lat == null) continue;
    const st = SH_STATUS[x.status] || SH_STATUS.standby;
    const m = L.marker([x.lat, x.lng], { icon: dense
        ? L.divIcon({ className: 'sh-pin sh-dot', html: `<span style="background:${st[1]}"></span>`, iconSize: [14, 14], iconAnchor: [7, 7] })
        : L.divIcon({ className: 'sh-pin', html: `<span style="background:${st[1]}">🏠</span>`, iconSize: [30, 30], iconAnchor: [15, 28] }), title: x.name })
      .bindPopup(`<b>${esc(x.name)}</b><br>${x.district ? 'อ.' + esc(x.district) + '<br>' : ''}สถานะ: <b style="color:${st[1]}">${st[0]}</b>` +
        (x.capacity != null ? `<br>รองรับ ${fmt(x.capacity)} คน` : '') +
        `<br><a href="https://www.google.com/maps/dir/?api=1&destination=${x.lat},${x.lng}" target="_blank" rel="noopener">🧭 นำทาง</a>`)
      .addTo(SH.layer);
    m.on('click', () => { const el = document.querySelector(`#shelter-list details[data-id="${CSS.escape(x.id)}"]`); if (el) el.open = true; });
    SH.markers[x.id] = m;
    pts.push([x.lat, x.lng]);
  }
  if (SH.me) pts.push(SH.me);
  if (pts.length) SH.map.fitBounds(pts, { padding: [24, 24], maxZoom: 13 });
}

function focusShelter(id) {
  const m = SH.markers[id];
  if (!m || !SH.map) return;
  $('#shelter-map').scrollIntoView({ behavior: 'smooth', block: 'center' });
  SH.map.setView(m.getLatLng(), 14);
  m.openPopup();
}

function shelterNearMe() {
  if (!navigator.geolocation) { alert('อุปกรณ์นี้ไม่รองรับการระบุตำแหน่ง'); return; }
  const b = $('#shelter-near');
  b.disabled = true; b.textContent = '📍 กำลังหา…';
  navigator.geolocation.getCurrentPosition(
    (p) => {
      SH.me = [p.coords.latitude, p.coords.longitude];
      L.marker(SH.me, { icon: personIcon(), zIndexOffset: 10000, title: 'ตำแหน่งปัจจุบันของคุณ' }).addTo(SH.layer).bindPopup(mePopup(p.coords.accuracy));
      b.disabled = false; b.textContent = '📍 เรียงตามระยะทาง';
      renderShelters();
    },
    () => { b.disabled = false; b.textContent = '📍 ใกล้ฉัน'; alert('ไม่สามารถระบุตำแหน่งได้ กรุณาอนุญาตการเข้าถึงตำแหน่ง'); },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }
  );
}

/* ---------------- สถานการณ์น้ำท่วมของหน่วยงาน (เมนู 1) ---------------- */
const SEV = { severe: ['#c62828', 'ท่วมหนัก'], risk: ['#ef6c00', 'เสี่ยง'], normal: ['#2e7d32', 'ท่วมน้อย'] };
const PLACE_ICON = { 'โรงเรียน': '🏫', 'ศพด.': '🧒', 'ปอเนาะ': '📖', 'ตาดีกา': '🕌', 'มัสยิด': '🕌', 'วัด': '🛕' };
let floodLoadedAt = 0;
const fmt = (n) => Number(n || 0).toLocaleString('th-TH');
const thDateShort = (d) => { if (!d) return '-'; const t = new Date(d + 'T00:00:00'); return isNaN(t) ? d : t.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }); };

async function loadFloodSummary(force) {
  if (!force && Date.now() - floodLoadedAt < 60000 && state.flood) return;
  if (!state.flood) state.flood = store.get('flood-summary');
  if (state.flood) renderFlood();
  try {
    state.flood = await getJSON('/api/flood-summary');
    store.set('flood-summary', state.flood);
    floodLoadedAt = Date.now();
    renderFlood();
  } catch {
    if (!state.flood) $('#flood-stats').innerHTML = '<p class="muted">โหลดข้อมูลไม่ได้ กรุณาตรวจสอบการเชื่อมต่อ</p>';
  }
}

function renderFlood() {
  const f = state.flood;
  if (!f) return;
  const st = f.stats || {};
  const tc = st.teaching || {};
  $('#flood-time').textContent = f.generated_at ? 'อัปเดต ' + ago(f.generated_at) : '';
  const cell = (v, label, cls = '') => `<div class="stat ${cls}"><b>${fmt(v)}</b><span>${label}</span></div>`;
  const bs = f.byStatus || {};
  const waiting = f.latest ? f.latest.filter((r) => r.status === 'pending').length : bs.pending || 0;   // นับเป็นหน่วยงาน ให้ตรงกับรายการด้านล่าง
  $('#flood-stats').innerHTML =
    cell(st.totalPlaces ?? bs.approved, 'แห่งที่ท่วมอยู่', st.totalPlaces ? 'warn' : 'ok') +
    cell(waiting, '⏳ แห่งที่รอยืนยัน', waiting ? 'warn' : '') +
    cell(st.severeCount, 'ท่วมหนัก ≥60 ซม.', st.severeCount ? 'bad' : '') +
    cell(st.riskCount, 'เสี่ยง 30–59 ซม.', st.riskCount ? 'warn' : '') +
    cell(tc.closed, 'หยุดทำการสอน', tc.closed ? 'bad' : '') +
    cell(st.totalStudents, 'ผู้เรียนได้รับผลกระทบ') +
    cell(Math.round(st.totalDamage || 0), 'ความเสียหาย (บาท)');
  const by = st.byPlaceType || {}, reg = f.registry || {};
  $('#flood-types').innerHTML = Object.keys(reg).map((t) =>
    `<span class="type-chip${by[t] ? ' has' : ''}">${PLACE_ICON[t] || '📍'} ${esc(t)} <b>${fmt(by[t] || 0)}</b><small>/${fmt(reg[t])}</small></span>`).join('');
  const pts = f.points || [];
  renderFloodList();
  const noPin = pts.filter((p) => !p.lat || !p.lng).length;
  $('#flood-nopin').textContent = noPin ? `อีก ${fmt(noPin)} แห่งยังไม่มีพิกัด จึงไม่แสดงบนแผนที่ (ดูได้ในรายการด้านล่าง)` : '';
  drawFloodLayer();
}

/* รายงานล่าสุดของทุกหน่วยงาน พร้อมสถานะ */
const REP_ST = { approved: ['✅', 'ยืนยัน'], pending: ['⏳', 'รอยืนยัน'], rejected: ['✖️', 'ยกเลิกรายงาน'] };
const FLOOD_PAGE = 15;
let floodFilter = '', floodShow = FLOOD_PAGE;
function renderFloodList() {
  const f = state.flood || {};
  const all = f.latest || (f.points || []).map((p) => ({ ...p, status: 'approved' }));   // ข้อมูลออฟไลน์จากรุ่นก่อนไม่มี latest
  const count = (k) => all.filter((r) => !k || r.status === k).length;
  const box = $('#flood-filter');
  box.innerHTML = [['', 'ทั้งหมด'], ...Object.entries(REP_ST).map(([k, v]) => [k, v[1]])].map(([k, label]) =>
    `<button type="button" class="chip${k === floodFilter ? ' on' : ''}" aria-pressed="${k === floodFilter}" data-st="${k}">${label} ${fmt(count(k))}</button>`).join('');
  box.onclick = (e) => {
    const b = e.target.closest('[data-st]');
    if (!b) return;
    floodFilter = b.dataset.st; floodShow = FLOOD_PAGE;
    renderFloodList();
    $(`#flood-filter [data-st="${floodFilter}"]`).focus();
  };
  const list = all.filter((r) => !floodFilter || r.status === floodFilter);
  $('#flood-list').innerHTML = list.slice(0, floodShow).map((p) => {
    const st = REP_ST[p.status] || REP_ST.pending, sv = SEV[p.severity] || SEV.normal;
    return `<li class="rep-${esc(p.status)}"><span><b>${PLACE_ICON[p.place_type] || '📍'} ${esc(p.school_name)}</b>` +
      `<small>อ.${esc(p.district || '-')} · ${thDateShort(p.report_date)}${p.teaching_status ? ' · ' + esc(p.teaching_status) : ''}</small></span>` +
      `<span class="rep-side"><span class="rep-st">${st[0]} ${st[1]}</span>` +
      (p.status === 'rejected' ? '' : `<span class="lvl" style="background:${sv[0]}">${fmt(p.water_level_cm)} ซม.</span>`) + '</span></li>';
  }).join('') || `<li><span class="muted">${all.length ? 'ไม่มีรายงานในสถานะนี้' : 'ยังไม่มีหน่วยงานรายงานเข้ามา'}</span></li>`;
  const more = $('#flood-more'), left = list.length - floodShow;
  more.hidden = left <= 0;
  more.textContent = `แสดงเพิ่ม (เหลือ ${fmt(left)} แห่ง)`;
  more.onclick = () => { floodShow += 50; renderFloodList(); };
}

function drawFloodLayer() {
  if (!map || !floodLayer) return;
  floodLayer.clearLayers();
  for (const p of state.flood?.points ?? []) {
    if (!p.lat || !p.lng) continue;
    const sv = SEV[p.severity] || SEV.normal;
    const sk = SEV[p.severity] ? p.severity : 'normal';
    L.marker([p.lat, p.lng], {
      icon: L.divIcon({ className: 'fl-pin', html: `<img src="/icons/flood-${sk}.svg" alt="" width="36" height="36">`, iconSize: [36, 36], iconAnchor: [18, 18], popupAnchor: [0, -16] }),
      title: `${p.school_name || ''} · ${sv[1]}`, zIndexOffset: sk === 'severe' ? 300 : sk === 'risk' ? 200 : 100,
    })
      .bindPopup(`<b>${PLACE_ICON[p.place_type] || ''} ${esc(p.school_name)}</b><br>${esc(p.place_type)} · อ.${esc(p.district || '-')}<br>` +
        `ระดับน้ำ: <b style="color:${sv[0]}">${fmt(p.water_level_cm)} ซม. (${sv[1]})</b><br>` +
        (p.teaching_status ? `การเรียนการสอน: ${esc(p.teaching_status)}<br>` : '') +
        (p.affected_students ? `ผู้ได้รับผลกระทบ: ${fmt(p.affected_students)} คน<br>` : '') +
        `<small>รายงานวันที่ ${thDateShort(p.report_date)}</small>`)
      .addTo(floodLayer);
  }
}

function drawLayers() {
  if (!map) return;
  drawFloodLayer();
  waterLayer.clearLayers();
  rainLayer.clearLayers();
  for (const s of state.rain?.stations ?? []) {
    if (!(s.r24 > 0) || s.lat == null) continue;
    L.circle([s.lat, s.lng], { radius: Math.min(9000, 800 + s.r24 * 60), color: '#1565c0', weight: 1, fillColor: '#1565c0', fillOpacity: Math.min(0.45, 0.1 + s.r24 / 300) })
      .bindPopup(`<b>${esc(s.name)}</b><br>อ.${esc(s.district)}<br>ฝน 24 ชม.: <b>${s.r24} มม.</b> · 1 ชม.: ${s.r1 ?? '-'} มม.<br><small>${esc(s.time)} · ${esc(s.agency || '')}</small>`)
      .addTo(rainLayer);
  }
  for (const s of state.water?.stations ?? []) {
    if (s.lat == null) continue;
    // ≥100% ล้นตลิ่ง · 90–99% สูง (แดง) · 70–89% เฝ้าระวัง (เหลือง) · <70% ปกติ (เขียว) · ไม่มีข้อมูล = จุดสีเทา
    const ico = s.pct == null ? null : s.pct >= 100 ? 'water-overflow' : s.pct >= 90 ? 'water-high' : s.pct >= 70 ? 'water-watch' : 'water-normal';
    (ico
      ? L.marker([s.lat, s.lng], {
          icon: L.divIcon({ className: 'ws-pin', html: `<img src="/icons/${ico}.svg" alt="" width="34" height="34">`, iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -15] }),
          title: `${s.name || ''} · ${s.pct.toFixed(0)}% ของตลิ่ง`, zIndexOffset: { 'water-overflow': 80, 'water-high': 60, 'water-watch': 40, 'water-normal': 20 }[ico],
        })
      : L.circleMarker([s.lat, s.lng], { radius: 9, color: '#fff', weight: 2, fillColor: pctColor(s.pct), fillOpacity: 1 }))
      .bindPopup(`<b>${esc(s.name)}</b><br>ต.${esc(s.subdistrict)} อ.${esc(s.district)}<br>${esc(s.river || '')}<br>
        ระดับน้ำ: <b>${s.pct != null ? s.pct.toFixed(0) + '% ของตลิ่ง' : 'ไม่มีข้อมูล'}</b><br>
        ${s.diff != null ? `${esc(s.diffText || '')} ${s.diff} ม.<br>` : ''}<small>${esc(s.time)} · ${esc(s.agency || '')}</small>`)
      .addTo(waterLayer);
  }
}

/* ---------------- เรดาร์ / naraflood ---------------- */
function initInfo() {
  $$('#page-info .tabs button').forEach((b) => {
    b.onclick = () => {
      $$('#page-info .tabs button').forEach((x) => x.classList.toggle('on', x === b));
      $$('#page-info .sub').forEach((s) => (s.hidden = s.id !== 'sub-' + b.dataset.sub));
      if (b.dataset.sub === 'sat') loadSat(); else satStop();
      const v = $('#tmdsat-video');
      if (b.dataset.sub === 'tmdsat') {
        // โหลดวิดีโอกรมอุตุฯ เมื่อกดครั้งแรก (ไฟล์ราว 3 MB) และโหลดใหม่ทุก 10 นาที
        const src = v.dataset.src + '?t=' + Math.floor(Date.now() / 600000);
        if (!v.src.endsWith(src)) { v.src = src; $$('#sub-tmdsat img[data-src]').forEach((i) => (i.src = i.dataset.src)); }
        v.play().catch(() => {});
      } else v.pause();
      const f = $(`#sub-${b.dataset.sub} iframe`);
      if (f && !f.src) {
        if (!navigator.onLine) { f.replaceWith(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'ต้องเชื่อมต่ออินเทอร์เน็ตเพื่อดูหน้านี้' })); return; }
        f.src = f.dataset.src;
      }
    };
  });
  const t = state.snapshot?.radar_updated_at;
  $('#radar-time').textContent = t ? `· อัปเดต ${ago(t)}` : '';
}
function refreshRadar() {
  const img = $('#radar-img');
  img.src = '/api/radar/nrt.jpg?t=' + Math.floor(Date.now() / 300000);
}

/* ---------------- ภาพดาวเทียมเคลื่อนไหว (Himawari-9) ---------------- */
const SAT = { frames: [], ok: [], i: 0, timer: null, playing: true, loadedAt: 0, loading: false };
const SAT_FMT = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const satUrl = (t) => '/api/satellite/frame/' + t + '.jpg';
function satVisible() {
  return !$('#page-info').hidden && !$('#sub-sat').hidden && document.visibilityState === 'visible';
}
function satShow(i) {
  const n = SAT.frames.length;
  if (!n) return;
  SAT.i = (i + n) % n;
  $('#sat-img').src = satUrl(SAT.frames[SAT.i]);
  $('#sat-range').value = SAT.i;
  $('#sat-time').textContent = SAT_FMT.format(new Date(SAT.frames[SAT.i])) + ' น.' + (SAT.i === n - 1 ? ' (ล่าสุด)' : '');
}
function satStop() { clearTimeout(SAT.timer); SAT.timer = null; }
function satStart() {
  satStop();
  if (!SAT.playing || SAT.frames.length < 2 || !satVisible()) return;
  const step = () => {
    if (!satVisible()) { SAT.timer = null; return; }
    let j = SAT.i;
    do { j = (j + 1) % SAT.frames.length; } while (!SAT.ok[j] && j !== SAT.i); // ข้ามเฟรมที่ยังโหลดไม่เสร็จ
    satShow(j);
    SAT.timer = setTimeout(step, j === SAT.frames.length - 1 ? 1800 : 450);
  };
  SAT.timer = setTimeout(step, 450);
}
async function loadSat() {
  if (SAT.loading) return;
  if (SAT.frames.length && Date.now() - SAT.loadedAt < 5 * 60 * 1000) { satStart(); return; }
  if (!navigator.onLine && !SAT.frames.length) { $('#sat-time').textContent = 'ต้องเชื่อมต่ออินเทอร์เน็ต'; return; }
  SAT.loading = true;
  try {
    const r = await fetch('/api/satellite/frames');
    const d = await r.json();
    if (!r.ok || !d.frames?.length) throw new Error(d.error || 'no_frames');
    SAT.frames = d.frames;
    SAT.ok = d.frames.map(() => false);
    SAT.loadedAt = Date.now();
    $('#sat-range').max = SAT.frames.length - 1;
    const last = SAT.frames.length - 1;
    // โหลดล่วงหน้าทุกเฟรม เพื่อให้ภาพเคลื่อนไหวลื่น
    SAT.frames.forEach((t, k) => {
      const im = new Image();
      im.onload = () => { SAT.ok[k] = true; };
      im.src = satUrl(t);
    });
    SAT.ok[last] = true;
    satShow(last);
    satStart();
  } catch (e) {
    $('#sat-time').textContent = 'โหลดภาพดาวเทียมไม่สำเร็จ ลองใหม่ภายหลัง';
  } finally {
    SAT.loading = false;
  }
}
function initSat() {
  const btn = $('#sat-play');
  btn.onclick = () => {
    SAT.playing = !SAT.playing;
    btn.textContent = SAT.playing ? '⏸' : '▶';
    if (SAT.playing) satStart(); else satStop();
  };
  $('#sat-range').oninput = (e) => {
    SAT.playing = false; btn.textContent = '▶'; satStop();
    satShow(Number(e.target.value));
  };
  document.addEventListener('visibilitychange', () => { if (satVisible()) satStart(); });
}

/* ---------------- สายด่วน ---------------- */
function renderHotlines() {
  const all = state.snapshot?.hotlines ?? [];
  const sel = $('#hotline-district');
  const d = sel.value;
  const list = all.filter((h) => !d || !h.district || h.district === d);
  $('#hotlines').innerHTML = list.length
    ? list.map((h) => `<li><a href="tel:${esc(String(h.phone).replace(/[^0-9+]/g, ''))}"><span>${esc(h.name)}<small>${esc(h.category || '')}${h.district ? ' · อ.' + esc(h.district) : ''}</small></span><span class="phone">${esc(h.phone)}</span></a></li>`).join('')
    : '<li class="muted">ยังไม่มีข้อมูลสายด่วน (ต้องเชื่อมต่ออินเทอร์เน็ตครั้งแรก)</li>';
}

/* ---------------- SOS ---------------- */
let gpsWatch = null, lastPos = null;

function openSOS() {
  const dlg = $('#sos-dlg');
  const f = $('#sos-form');
  f.phone.value = store.get('me:phone', '') || '';
  f.name.value = store.get('me:name', '') || '';
  $('#needs').innerHTML = NEEDS.map((n) => `<button type="button" class="chip" data-v="${esc(n)}">${esc(n)}</button>`).join('');
  $$('#needs .chip').forEach((b) => (b.onclick = () => b.classList.toggle('on')));
  const gps = $('#gps');
  lastPos = null;
  if (!navigator.geolocation) {
    gps.textContent = 'อุปกรณ์นี้ระบุตำแหน่งไม่ได้ กรุณาบอกจุดสังเกตในรายละเอียด';
    gps.className = 'gps bad';
  } else {
    gps.textContent = '📍 กำลังหาตำแหน่ง… (อนุญาตการเข้าถึงตำแหน่ง)';
    gps.className = 'gps';
    gpsWatch = navigator.geolocation.watchPosition(
      (p) => {
        lastPos = p.coords;
        gps.textContent = `📍 ได้ตำแหน่งแล้ว (คลาดเคลื่อน ~${Math.round(p.coords.accuracy)} ม.)`;
        gps.className = 'gps ok';
      },
      () => {
        gps.textContent = '⚠️ ระบุตำแหน่งไม่ได้ กรุณาบอกจุดสังเกต/บ้านเลขที่ในรายละเอียด';
        gps.className = 'gps bad';
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 }
    );
  }
  dlg.showModal();
}

function closeSOS() {
  if (gpsWatch != null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null;
  $('#sos-dlg').close();
}

function sosText(item) {
  const loc = item.lat != null ? `พิกัด https://maps.google.com/?q=${item.lat.toFixed(6)},${item.lng.toFixed(6)}` : '';
  return ['ขอความช่วยเหลือน้ำท่วม!', item.needs.length ? 'ต้องการ: ' + item.needs.join(', ') : '', item.people_count ? `${item.people_count} คน` : '',
    item.name ? 'ชื่อ ' + item.name : '', item.phone ? 'โทร ' + item.phone : '', item.note, loc].filter(Boolean).join(' ');
}

function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}
async function submitSOS(e) {
  e.preventDefault();
  const f = $('#sos-form');
  const btn = f.querySelector('button[type=submit]');
  if (btn.disabled) return;
  const item = {
    client_id: uid(),
    phone: f.phone.value.trim(),
    name: f.name.value.trim(),
    people_count: Number(f.people_count.value) || 1,
    needs: $$('#needs .chip.on').map((b) => b.dataset.v),
    note: f.note.value.trim(),
    lat: lastPos?.latitude ?? null,
    lng: lastPos?.longitude ?? null,
    accuracy: lastPos?.accuracy ?? null,
    created_at: new Date().toISOString(),
  };
  const err = $('#sos-err');
  err.hidden = true;
  if (!item.phone && item.lat == null) {
    err.textContent = 'กรุณาใส่เบอร์โทร หรือรอให้ระบบหาตำแหน่งได้ก่อน';
    err.hidden = false;
    f.phone.focus();
    return;
  }
  if (item.phone) store.set('me:phone', item.phone);
  if (item.name) store.set('me:name', item.name);
  btn.disabled = true;
  btn.textContent = 'กำลังส่ง…';
  // เก็บลงเครื่องก่อนส่งเสมอ: ปิดแอปหรือสัญญาณหลุดกลางทาง คำขอไม่หาย
  let queued = false;
  try { await FCQueue.add(item); queued = true; } catch {}
  store.set('sos:last', { client_id: item.client_id, at: item.created_at, status: 'queued' });
  let result = 'queued', msg = '';
  try {
    const r = await FCQueue.send(item);
    if (r.ok) {
      result = r.data.notified === false ? 'sent-nobody' : 'sent';
      setSosLast({ status: r.data.status || 'new' });
    } else if (r.status === 400) { result = 'error'; msg = r.data.message || 'ส่งไม่สำเร็จ'; store.set('sos:last', null); }
    else if (r.status === 429) { result = 'error'; msg = r.data.message || 'ส่งคำขอถี่เกินไป'; }
    if (r.ok || r.status === 400) await FCQueue.remove(item.client_id).catch(() => {});
  } catch {}
  if (result === 'queued') {
    if (!queued) { result = 'error'; msg = 'ส่งไม่สำเร็จ และเครื่องนี้เก็บคำขอไว้ไม่ได้ โปรดโทรสายด่วนทันที'; store.set('sos:last', null); }
    try { (await navigator.serviceWorker?.getRegistration())?.sync?.register('sos-sync'); } catch {}
  }
  btn.disabled = false;
  btn.textContent = 'ส่งขอความช่วยเหลือ';
  closeSOS();
  f.reset();
  showDone(result, msg, item);
  renderOutbox();
  watchSos();
}

/* สถานะคำขอล่าสุดของเครื่องนี้ แสดงบนสุดของแอปจนกว่าจะปิดเรื่อง */
const SOS_STATUS = {
  queued: ['📥', 'คำขอ SOS ยังไม่ถูกส่ง', 'รอสัญญาณอินเทอร์เน็ต หากเร่งด่วนโปรดโทร 1784'],
  new: ['🆘', 'ส่งคำขอ SOS แล้ว · รอเจ้าหน้าที่รับเรื่อง', 'หากเร่งด่วนหรือยังไม่มีผู้ติดต่อกลับ โปรดโทร 1784'],
  acknowledged: ['🚤', 'เจ้าหน้าที่รับเรื่องแล้ว', 'โปรดเปิดเครื่องและรับสายที่ติดต่อกลับ'],
  resolved: ['✅', 'ปิดเรื่องแล้ว: ช่วยเหลือเรียบร้อย', 'หากยังต้องการความช่วยเหลือ กดขอ SOS ใหม่ได้'],
  invalid: ['⛔', 'เจ้าหน้าที่ปิดคำขอนี้', 'หากยังต้องการความช่วยเหลือ โปรดโทร 1784'],
};
let sosTimer = null;
function setSosLast(patch) { const s = store.get('sos:last'); if (s) store.set('sos:last', { ...s, ...patch }); }
function renderSosStatus() {
  const s = store.get('sos:last'), box = $('#sos-status');
  const t = s && Date.now() - Date.parse(s.at) < 3 * 864e5 ? SOS_STATUS[s.status || 'new'] : null;
  box.hidden = !t;
  if (!t) return;
  box.className = 'card sos-status st-' + (s.status || 'new');
  const at = new Date(s.at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  box.innerHTML = `<span class="ss-ic" aria-hidden="true">${t[0]}</span><div><b>${t[1]}</b><small>${t[2]} · ส่งเมื่อ ${esc(at)} น.</small></div>` +
    `<a class="btn small danger" href="tel:1784">โทร 1784</a>` +
    (s.status === 'queued' ? '<button type="button" class="btn small" id="sos-status-send">ส่งตอนนี้</button>' : '') +
    (['resolved', 'invalid'].includes(s.status) ? '<button type="button" class="btn small ghost" id="sos-status-close">ปิด</button>' : '');
  const now = $('#sos-status-send');
  if (now) now.onclick = async () => { now.disabled = true; now.textContent = 'กำลังส่ง…'; await flushOutbox(); watchSos(); };
  const c = $('#sos-status-close');
  if (c) c.onclick = () => { store.set('sos:last', null); renderSosStatus(); };
}
async function watchSos() {
  clearTimeout(sosTimer);
  renderSosStatus();
  const s = store.get('sos:last');
  if (!s || ['resolved', 'invalid'].includes(s.status) || Date.now() - Date.parse(s.at) > 3 * 864e5) return;
  if (navigator.onLine && document.visibilityState === 'visible') {
    try {
      const r = await fetch('/api/sos/status/' + encodeURIComponent(s.client_id), { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); if (SOS_STATUS[j.status] && j.status !== s.status) { setSosLast({ status: j.status }); renderSosStatus(); } }
    } catch {}
  }
  sosTimer = setTimeout(watchSos, 30000);
}

function showDone(result, msg, item) {
  const text = sosText(item);
  const [title, body] = {
    sent: ['✅ ส่งคำขอถึงระบบแล้ว', 'แจ้งเตือนเจ้าหน้าที่แล้ว และกำลังรอการรับเรื่อง ดูสถานะได้ที่ด้านบนของหน้าแรก หากเร่งด่วนหรือยังไม่มีผู้ติดต่อกลับ โปรดโทร 1784 ทันที'],
    'sent-nobody': ['⚠️ บันทึกคำขอแล้ว โปรดโทร 1784', 'ระบบรับคำขอไว้แล้ว แต่ขณะนี้ยังไม่มีเจ้าหน้าที่เปิดรับการแจ้งเตือน กรุณาโทร 1784 เพื่อให้ได้รับความช่วยเหลือเร็วที่สุด'],
    queued: ['📥 บันทึกคำขอไว้ในเครื่องแล้ว', 'ยังส่งไม่ถึงเจ้าหน้าที่ เพราะสัญญาณอินเทอร์เน็ตไม่พอ ระบบจะส่งให้เมื่อมีสัญญาณ (โปรดเปิดแอปนี้ไว้) ระหว่างนี้โปรดโทรสายด่วน หรือส่ง SMS พร้อมพิกัดถึงผู้ที่ช่วยได้'],
    error: ['⚠️ ส่งไม่สำเร็จ', msg],
  }[result];
  $('#sos-done-title').textContent = title;
  $('#sos-done-msg').textContent = body;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  $('#sos-sms').href = `sms:${ios ? '&' : '?'}body=${encodeURIComponent(text)}`;
  $('#sos-copy').onclick = async () => {
    try { await navigator.clipboard.writeText(text); $('#sos-copy').textContent = 'คัดลอกแล้ว ✓'; } catch { prompt('คัดลอกข้อความนี้', text); }
  };
  $('#sos-done').showModal();
}

async function renderOutbox() {
  const box = $('#outbox');
  let items = [];
  try { items = await FCQueue.all(); } catch {}
  box.hidden = !items.length;
  box.innerHTML = items.length ? `📥 มีคำขอ SOS รอส่ง ${items.length} รายการ จะส่งอัตโนมัติเมื่อมีอินเทอร์เน็ต <button type="button" class="btn small" id="flush">ส่งตอนนี้</button>` : '';
  const b = $('#flush');
  if (b) b.onclick = flushOutbox;
}
async function flushOutbox() {
  try {
    const n = await FCQueue.flush();
    if (n) { setSosLast({ status: 'new' }); watchSos(); }
  } catch {}
  renderOutbox();
}

/* ---------------- การแจ้งเตือน ---------------- */
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function b64ToBytes(s) {
  const p = '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
function prefs() {
  const p = { alerts: $('#pref-alerts').checked, districts: $$('#pref-districts .chip.on').map((b) => b.dataset.v) };
  const box = $('#pref-reports');
  if (box.dataset.set) p.reports = box.checked;   // ยังไม่เคยเลือกเอง → ให้เซิร์ฟเวอร์ใช้ค่าเริ่มต้นตามบทบาท
  return p;
}
const REPORT_STAFF = ['admin', 'affiliation', 'province', 'district', 'school'];
async function initReportPref(saved) {
  const box = $('#pref-reports');
  if (typeof saved.reports === 'boolean') { box.checked = saved.reports; box.dataset.set = '1'; }
  try {
    const r = await fetch('/api/auth/me', { credentials: 'same-origin' });
    const user = r.ok ? (await r.json()).user : null;
    if (user && REPORT_STAFF.includes(user.role)) {
      $('#pref-reports-hint').textContent = 'แจ้งเมื่อมีผู้บันทึกรายงานใหม่ในพื้นที่รับผิดชอบ และเมื่อรายงานได้รับการยืนยัน';
      if (!box.dataset.set) box.checked = true;
    }
  } catch {}
  // ผูกการสมัครรับกับบัญชีที่ล็อกอินอยู่ตอนนี้
  if (Notification?.permission === 'granted') { const s = await currentSub(); if (s) saveSub(s).catch(() => {}); }
}
async function currentSub() {
  const reg = await navigator.serviceWorker?.ready;
  return reg?.pushManager ? reg.pushManager.getSubscription() : null;
}
async function saveSub(sub) {
  const r = await fetch('/api/push/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), prefs: prefs() }) });
  if (!r.ok) throw new Error('subscribe ' + r.status);
  store.set('push:prefs', prefs());
}
async function renderPush() {
  const status = $('#push-status');
  const on = $('#push-on'), off = $('#push-off');
  $('#ios-guide').hidden = !(isIOS && !isStandalone);
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    status.textContent = isIOS && !isStandalone ? 'ติดตั้งแอปลงหน้าจอก่อน แล้วเปิดจากไอคอนเพื่อรับแจ้งเตือน' : 'เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือน';
    on.hidden = true; off.hidden = true;
    return;
  }
  const sub = await currentSub();
  if (Notification.permission === 'denied') {
    status.textContent = '❌ การแจ้งเตือนถูกบล็อก กรุณาเปิดสิทธิ์การแจ้งเตือนของเว็บนี้ในการตั้งค่าเบราว์เซอร์';
    on.hidden = true; off.hidden = !sub;
  } else if (sub) {
    status.textContent = '🔔 เปิดรับการแจ้งเตือนแล้ว';
    on.hidden = true; off.hidden = false;
  } else {
    status.textContent = '🔕 ยังไม่ได้เปิดรับการแจ้งเตือน';
    on.hidden = false; off.hidden = true;
  }
}
async function enablePush() {
  try {
    const key = state.config?.vapidPublicKey;
    if (!key) throw new Error('no key');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { renderPush(); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) }));
    await saveSub(sub);
  } catch (e) {
    alert('เปิดการแจ้งเตือนไม่สำเร็จ ' + (navigator.onLine ? '' : '(ต้องเชื่อมต่ออินเทอร์เน็ต)'));
  }
  renderPush();
}
async function disablePush() {
  const sub = await currentSub();
  if (sub) {
    fetch('/api/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
    await sub.unsubscribe();
  }
  renderPush();
}
function initSettings() {
  const saved = store.get('push:prefs', { alerts: true, districts: [] });
  $('#pref-alerts').checked = saved.alerts !== false;
  $('#pref-districts').innerHTML = state.districts.map((d) => `<button type="button" class="chip ${saved.districts?.includes(d) ? 'on' : ''}" data-v="${esc(d)}">${esc(d)}</button>`).join('');
  const onChange = async () => { store.set('push:prefs', prefs()); const s = await currentSub(); if (s) saveSub(s).catch(() => {}); };
  $$('#pref-districts .chip').forEach((b) => (b.onclick = () => { b.classList.toggle('on'); onChange(); }));
  $('#pref-alerts').onchange = onChange;
  $('#pref-reports').onchange = (e) => {
    e.target.dataset.set = '1';
    onChange();
    if (e.target.checked && 'Notification' in window && Notification.permission !== 'granted') enablePush();
  };
  if ('Notification' in window) initReportPref(saved);
  $('#push-on').onclick = enablePush;
  $('#push-off').onclick = disablePush;
  $('#me-name').value = store.get('me:name', '') || '';
  $('#me-phone').value = store.get('me:phone', '') || '';
  bindAutosave('me-name', 'me:name');
  bindAutosave('me-phone', 'me:phone');
  renderPush();
}

/* ---------------- ติดตั้งแอป ---------------- */
let installEvt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('#install').hidden = false; });
addEventListener('appinstalled', () => { $('#install').hidden = true; $('#install-done').hidden = false; });

/* ---------------- นำทาง ---------------- */
// เมนู 1 = #report (หน้าแรก) · เมนู 2 = #help (หน้าหลักเดิม: SOS) · ลิงก์เก่า #home → ช่วยเหลือ, #map → สถานการณ์
const PAGE_ALIAS = { help: 'home', home: 'home', map: 'report', report: 'report', info: 'info', hotlines: 'hotlines', settings: 'settings' };
function route() {
  const page = (location.hash || '#report').slice(1);
  const valid = PAGE_ALIAS[page] || 'report';
  $$('.page').forEach((p) => (p.hidden = p.id !== 'page-' + valid));
  $$('.tabbar a').forEach((a) => {
    const on = a.dataset.page === valid;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  if (valid === 'report') { initMap(); loadFloodSummary(); }
  if (valid === 'home') loadShelters();
  if (valid === 'info') { refreshRadar(); loadSat(); } else { satStop(); $('#tmdsat-video')?.pause(); }
  if (valid === 'settings') renderPush();
  scrollTo(0, 0);
}

/* ---------------- นาฬิกาเวลาจริง (เวลาประเทศไทย, ปี พ.ศ.) ---------------- */
const TH_DATE = new Intl.DateTimeFormat('th-TH-u-ca-buddhist', { timeZone: 'Asia/Bangkok', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const TH_TIME = new Intl.DateTimeFormat('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
function tickClock() {
  const now = new Date();
  const d = $('#lc-date'), t = $('#lc-time');
  if (!d || !t) return;
  const ds = 'วัน' + TH_DATE.format(now).replace(/^วัน/, '').replace(/ที่\s*/, 'ที่ ').replace(/(\d{4})$/, 'พ.ศ. $1');
  if (d.textContent !== ds) { d.textContent = ds; d.dateTime = now.toISOString().slice(0, 10); }
  t.textContent = TH_TIME.format(now);
  t.dateTime = now.toISOString();
}
function startClock() {
  tickClock();
  // ตั้งให้ตรงต้นวินาที แล้วเดินทุก 1 วินาที
  setTimeout(() => { tickClock(); setInterval(tickClock, 1000); }, 1000 - (Date.now() % 1000));
}

/* ---------------- เกี่ยวกับระบบ · ติดต่อ · สนับสนุน (หน้าตั้งค่า) ---------------- */
const textHtml = (t) => esc(t).replace(/\n/g, '<br>');
function linkLabel(url, label, fallback) {
  if (label) return label;
  if (/^tel:/i.test(url)) return '📞 โทร ' + url.slice(4);
  if (/^mailto:/i.test(url)) return '✉️ ' + url.slice(7);
  if (/line\.me|lin\.ee/i.test(url)) return '💬 LINE';
  return fallback;
}
function setLink(el, url, label, fallback) {
  if (!el) return;
  el.hidden = !url;
  if (!url) return;
  el.href = url;
  el.textContent = linkLabel(url, label, fallback);
  if (/^(tel|mailto):/i.test(url)) { el.removeAttribute('target'); } else { el.target = '_blank'; }
}
function renderAbout() {
  const a = state.config?.about;
  if (!a || !$('#about-card')) return;
  $('#about-org').textContent = a.org || 'สำนักงานศึกษาธิการจังหวัดนราธิวาส';
  $('#about-contact').innerHTML = textHtml(a.contact_text || '');
  setLink($('#about-contact-btn'), a.contact_url, a.contact_label, 'ติดต่อเรา');
  $('#about-support').hidden = !a.support_on;
  $('#about-support-text').innerHTML = textHtml(a.support_text || '');
  setLink($('#about-support-btn'), a.support_url, a.support_label, 'ดูรายละเอียดการสนับสนุน');
  $('#about-src').innerHTML = a.source_url ? `<a href="${esc(a.source_url)}" target="_blank" rel="noopener">ซอร์สโค้ด</a> · ` : '';
}
async function renderVersion() {
  let v = '';
  try { v = (await caches.keys()).map((k) => (k.match(/fc-v\d+/) || [])[0]).find(Boolean) || ''; } catch { /* ไม่มี cache API */ }
  if (!v) { try { v = ((await (await fetch('/sw.js')).text()).match(/fc-v\d+/) || [])[0] || ''; } catch {} }
  $('#about-ver').textContent = v ? 'รุ่น ' + v.replace('fc-', '') + ' · ' : '';
}

function netStatus() {
  $('#net').hidden = navigator.onLine;
  if (navigator.onLine) { flushOutbox(); }
}

async function main() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'sos-sent') { renderOutbox(); setSosLast({ status: 'new' }); watchSos(); } });
  }
  state.config = store.get('config');
  try { state.config = await getJSON('/api/config'); store.set('config', state.config); } catch {}
  state.districts = store.get('districts', []);
  try { state.districts = (await getJSON('/api/districts')).districts; store.set('districts', state.districts); } catch {}

  $('#sos-btn').onclick = openSOS;
  $('#sos-btn-top').onclick = openSOS;
  $('#sos-cancel').onclick = closeSOS;
  $('#sos-form').onsubmit = submitSOS;
  $('#sos-done-close').onclick = () => $('#sos-done').close();
  $('#hotline-district').innerHTML = '<option value="">ทุกอำเภอ</option>' + state.districts.map((d) => `<option>${esc(d)}</option>`).join('');
  $('#hotline-district').onchange = renderHotlines;
  $('#install').onclick = async () => { if (installEvt) { installEvt.prompt(); installEvt = null; $('#install').hidden = true; } };
  if (isStandalone) $('#install-done').hidden = false;

  $('#ticker-toggle').onclick = () => {
    const d = $('#alerts'), open = d.hidden;
    d.hidden = !open;
    $('#ticker-toggle').setAttribute('aria-expanded', String(open));
  };
  $('#shelter-district').onchange = () => { SH.show = 30; renderShelters(); };
  $('#shelter-open-only').onchange = () => { SH.show = 30; renderShelters(); };
  $('#shelter-near').onclick = shelterNearMe;
  $('#cookie-settings').onclick = (e) => { e.preventDefault(); window.fcConsent?.reset(); };
  addEventListener('hashchange', route);
  addEventListener('online', netStatus);
  addEventListener('offline', netStatus);
  renderAlerts(); renderHotlines(); renderWater(); renderRain();
  initInfo();
  initSat();
  initSettings();
  startClock();
  renderAbout();
  renderVersion();
  route();
  netStatus();
  renderOutbox();
  watchSos();
  if (new URLSearchParams(location.search).get('sos') === '1') openSOS();

  await Promise.allSettled([loadSnapshot(), loadThaiWater()]);
  initInfo();
  // อัปเดตทุก 5 นาทีขณะเปิดหน้าอยู่
  setInterval(() => { if (document.visibilityState === 'visible' && navigator.onLine) { flushOutbox(); loadSnapshot(); loadThaiWater(); } }, 5 * 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) { flushOutbox(); watchSos(); loadSnapshot(); loadThaiWater(); } });
}

main();
