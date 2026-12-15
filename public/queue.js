/* คิว SOS ออฟไลน์ (IndexedDB) ใช้ร่วมกันระหว่างหน้าเว็บและ service worker */
(function (g) {
  const DB = 'floodcare', STORE = 'sos-outbox';
  function open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'client_id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function tx(mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
      t.onerror = () => rej(t.error);
    });
  }
  const FCQueue = {
    add: (item) => tx('readwrite', (s) => s.put(item)),
    all: () => tx('readonly', (s) => s.getAll()),
    remove: (id) => tx('readwrite', (s) => s.delete(id)),
    /** ส่งทุกรายการในคิว คืนจำนวนที่ส่งสำเร็จ */
    async flush() {
      const items = await FCQueue.all();
      let sent = 0;
      for (const item of items) {
        try {
          const res = await fetch('/api/sos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item),
          });
          if (res.ok || res.status === 400) {
            await FCQueue.remove(item.client_id); // 400 = ข้อมูลไม่ถูกต้อง ส่งซ้ำก็ไม่ผ่าน
            if (res.ok) sent++;
          }
        } catch (e) {
          break; // ยังไม่มีเน็ต
        }
      }
      return sent;
    },
  };
  g.FCQueue = FCQueue;
})(typeof self !== 'undefined' ? self : window);
