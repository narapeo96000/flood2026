/* สถิติการใช้งาน NARAPEO FLOOD CARE
 * 1) Cloudflare Web Analytics — ไม่ใช้ cookie ไม่เก็บข้อมูลระบุตัวบุคคล ทำงานเสมอ
 * 2) Google Tag Manager (GTM-5MN7WPPC) → Google Analytics
 *    ใช้ Consent Mode v2: ค่าเริ่มต้น "ปฏิเสธ" จนกว่าผู้ใช้กดยอมรับ (PDPA)
 *    เมนูในหน้าแรกสลับด้วย # จึงส่งเหตุการณ์ virtual_page_view ทุกครั้งที่เปลี่ยนเมนู
 */
(function () {
  'use strict';
  var GTM_ID = 'GTM-5MN7WPPC';
  var CF_TOKEN = '76fc437bd5d04e04b94ae88512294c59';
  var KEY = 'fc:consent'; // 'granted' | 'denied'

  function add(src, attrs) {
    var s = document.createElement('script');
    s.src = src;
    s.async = true;
    for (var k in attrs || {}) s.setAttribute(k, attrs[k]);
    document.head.appendChild(s);
  }

  /* ---------- Cloudflare Web Analytics ---------- */
  add('https://static.cloudflareinsights.com/beacon.min.js', { defer: '', 'data-cf-beacon': JSON.stringify({ token: CF_TOKEN, spa: true }) });

  /* ---------- Google Tag Manager + Consent Mode ---------- */
  var dl = (window.dataLayer = window.dataLayer || []);
  function gtag() { dl.push(arguments); }
  window.gtag = window.gtag || gtag;

  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) {}
  var ok = saved === 'granted' ? 'granted' : 'denied';
  gtag('consent', 'default', {
    ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied',
    analytics_storage: ok, functionality_storage: 'granted', security_storage: 'granted',
    wait_for_update: 500,
  });
  gtag('set', 'ads_data_redaction', true);
  dl.push({ 'gtm.start': new Date().getTime(), event: 'gtm.js' });
  add('https://www.googletagmanager.com/gtm.js?id=' + GTM_ID);

  /* ---------- เมนู (#report, #help, …) เป็นหน้าเสมือน ---------- */
  var MENU = { report: 'สถานการณ์', map: 'สถานการณ์', info: 'เรดาร์', help: 'ช่วยเหลือ', home: 'ช่วยเหลือ', hotlines: 'สายด่วน', settings: 'ตั้งค่า' };
  var last = '';
  function pageView() {
    var h = (location.hash || '').replace(/^#/, '').split(/[?&]/)[0];
    var path = location.pathname === '/' || location.pathname === '/index.html'
      ? '/' + (MENU[h] ? h : 'report')
      : location.pathname;
    if (path === last) return;
    last = path;
    dl.push({
      event: 'virtual_page_view',
      page_path: path,
      page_location: location.origin + path,
      page_title: (MENU[h] || document.title) + ' · NARAPEO FLOOD CARE',
    });
  }
  addEventListener('hashchange', pageView);
  pageView();

  /* ปุ่ม/ลิงก์ที่ใส่ data-track="ชื่อเหตุการณ์" จะส่งเหตุการณ์อัตโนมัติ */
  document.addEventListener('click', function (e) {
    var el = e.target.closest && e.target.closest('[data-track], a[href^="tel:"], a[href*="google.com/maps/dir"]');
    if (!el) return;
    var name = el.getAttribute('data-track') ||
      (el.href && el.href.indexOf('tel:') === 0 ? 'call' : 'navigate');
    dl.push({ event: 'fc_' + name, fc_label: (el.getAttribute('data-track-label') || el.textContent || '').trim().slice(0, 80) });
  }, true);

  /* ---------- แถบขอความยินยอม ---------- */
  function setConsent(v) {
    try { localStorage.setItem(KEY, v); } catch (e) {}
    gtag('consent', 'update', { analytics_storage: v });
    var b = document.getElementById('fc-consent');
    if (b) b.remove();
  }
  window.fcConsent = { reset: function () { try { localStorage.removeItem(KEY); } catch (e) {} showBar(); } };

  function showBar() {
    if (document.getElementById('fc-consent')) return;
    var hasTab = !!document.querySelector('.tabbar');
    var bar = document.createElement('div');
    bar.id = 'fc-consent';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', 'การใช้คุกกี้');
    bar.style.cssText = 'position:fixed;left:10px;right:10px;z-index:3000;max-width:560px;margin:0 auto;' +
      'bottom:calc(' + (hasTab ? '76px' : '12px') + ' + env(safe-area-inset-bottom));' +
      'background:#0d3b66;color:#fff;border-radius:14px;padding:8px 12px;box-shadow:0 6px 24px rgba(0,0,0,.3);' +
      'display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;font-size:14px;line-height:1.45;font-family:inherit';
    bar.innerHTML =
      '<div style="flex:1 1 190px">ใช้คุกกี้เก็บสถิติแบบไม่ระบุตัวตน ไม่ใช้โฆษณา ' +
      '<a href="/privacy.html" style="color:#ffd97a">รายละเอียด</a></div>' +
      '<div style="display:flex;gap:8px;margin-left:auto">' +
      '<button type="button" data-v="denied" style="background:transparent;color:#fff;border:1px solid rgba(255,255,255,.6);border-radius:10px;padding:0 14px;min-height:44px;font:inherit;cursor:pointer">ไม่ยินยอม</button>' +
      '<button type="button" data-v="granted" style="background:#ffb300;color:#1a1a1a;border:0;border-radius:10px;padding:0 16px;min-height:44px;font:inherit;font-weight:700;cursor:pointer">ยอมรับ</button></div>';
    bar.addEventListener('click', function (e) {
      var v = e.target.getAttribute && e.target.getAttribute('data-v');
      if (v) setConsent(v);
    });
    document.body.appendChild(bar);
  }
  if (!saved) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showBar);
    else showBar();
  }
})();
