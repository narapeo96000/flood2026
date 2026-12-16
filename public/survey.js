(function () {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const stars = (n) => '★'.repeat(Math.round(n || 0)) + '☆'.repeat(5 - Math.round(n || 0));
  const fmt = (v) => (v == null ? '-' : Number(v).toFixed(2));

  function starInput(box, name) {
    box.innerHTML = [5, 4, 3, 2, 1].map((v) =>
      `<input type="radio" name="${name}" id="${name}-${v}" value="${v}"><label for="${name}-${v}" title="${v} คะแนน" aria-label="${v} คะแนน">★</label>`).join('');
  }

  async function loadSummary() {
    try {
      const s = await fetch('/api/survey/summary').then((r) => r.json());
      if (!s.n) { $('#sum-empty').textContent = 'ยังไม่มีผู้ประเมิน — เป็นคนแรกที่ร่วมประเมินได้ด้านล่าง'; return; }
      $('#sum-empty').hidden = true; $('#sum-body').hidden = false;
      $('#s-overall').textContent = fmt(s.overall);
      $('#s-stars').textContent = stars(s.overall);
      $('#s-n').textContent = `จากผู้ประเมิน ${s.n.toLocaleString('th-TH')} คน (30 วันล่าสุด ${s.last30.toLocaleString('th-TH')} คน)`;
      $('#s-items').innerHTML = s.items.map((i) =>
        `<div class="bar-row"><span>${esc(i.text)}</span><div class="bar"><i style="width:${(i.avg || 0) * 20}%"></i></div><span class="v">${fmt(i.avg)}</span></div>`).join('');
      $('#s-dist').innerHTML = [5, 4, 3, 2, 1].map((k) => {
        const n = s.distribution[k] || 0;
        return `<div class="bar-row dist-row"><span>${k} ★</span><div class="bar"><i style="width:${(n / s.n) * 100}%"></i></div><span class="v">${n}</span></div>`;
      }).join('');
      $('#s-groups').textContent = s.groups.map((g) => `${g.group} ${g.n} คน (เฉลี่ย ${fmt(g.avg)})`).join(' · ');
    } catch { $('#sum-empty').textContent = 'โหลดสรุปผลไม่ได้ในขณะนี้'; }
  }

  async function init() {
    const q = await fetch('/api/survey/questions').then((r) => r.json());
    $('#grp').insertAdjacentHTML('beforeend', q.groups.map((g) => `<option>${esc(g)}</option>`).join(''));
    $('#qs').innerHTML = q.questions.map((x, i) => `<fieldset><legend>${i + 1}. ${esc(x.text)}</legend><div class="stars" data-name="${x.key}"></div></fieldset>`).join('');
    document.querySelectorAll('.stars').forEach((b) => starInput(b, b.dataset.name));
    loadSummary();
  }

  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target, msg = $('#msg');
    const body = Object.fromEntries(new FormData(f).entries());
    if (!body.overall) { msg.className = 'err'; msg.textContent = 'กรุณาให้คะแนนความพึงพอใจโดยรวม'; return; }
    $('#send').disabled = true; msg.className = ''; msg.textContent = 'กำลังส่ง...';
    try {
      const r = await fetch('/api/survey', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.message || 'ส่งไม่สำเร็จ');
      msg.className = 'ok'; msg.textContent = '✓ ขอบคุณสำหรับการประเมิน';
      f.reset(); loadSummary();
    } catch (err) { msg.className = 'err'; msg.textContent = err.message; }
    $('#send').disabled = false;
  });
  init();
})();
