// Remotku versi web: pengganti window.api saat dibuka di browser (tanpa Electron).
// Versi web hanya bisa MENGENDALIKAN komputer lain; tidak bisa dikendalikan.
(() => {
  'use strict';
  if (window.remotku) return; // berjalan di aplikasi desktop

  const KEY = 'remotku-web-settings';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (_) { return {}; } };
  const save = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (_) {} };
  const randId = () => String(100000000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000000));
  const ua = navigator.userAgent;
  const platform = /Mac/i.test(ua) ? 'darwin' : /Win/i.test(ua) ? 'win32' : 'linux';

  let s = load();
  if (!/^\d{9}$/.test(s.id || '')) s.id = randId();
  for (const k of ['turnUrl', 'turnUser', 'turnPass', 'serverUrl']) if (typeof s[k] !== 'string') s[k] = '';
  save(s);

  const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const enc = new TextEncoder();

  // file yang diterima dikumpulkan di memori lalu diunduh lewat browser
  const files = new Map();
  let seq = 0;
  const notAllowed = () => Promise.reject(new Error('tidak tersedia di versi web'));

  window.remotku = {
    isWeb: true,
    getSettings: async () => ({ ...s, password: '', platform }),
    setSettings: async (patch) => {
      for (const k of ['turnUrl', 'turnUser', 'turnPass', 'serverUrl']) {
        if (typeof patch?.[k] === 'string') s[k] = patch[k].trim();
      }
      save(s);
      return { ...s, password: '', platform };
    },
    newId: async () => { s.id = randId(); save(s); return s.id; },
    newPassword: async () => '',

    permStatus: async () => ({ mac: false, screen: true, accessibility: true }),
    askAccessibility: async () => {},
    openScreenPrefs: async () => {},

    // HMAC-SHA256(kata sandi, nonce) — identik dengan versi desktop
    hmac: async (password, nonce) => {
      const key = await crypto.subtle.importKey('raw', enc.encode(String(password)),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return hex(await crypto.subtle.sign('HMAC', key, enc.encode(String(nonce))));
    },
    nonce: notAllowed,
    verify: async () => ({ ok: false, locked: false }),
    hostStart: notAllowed,
    hostStop: async () => {},
    input: () => {},

    fileBegin: async (name, size) => {
      const id = ++seq;
      files.set(id, { name: String(name).split(/[\\/]/).pop() || 'file', size: Number(size) || 0, got: 0, parts: [] });
      return id;
    },
    fileChunk: async (id, data) => {
      const f = files.get(id);
      if (!f) throw new Error('transfer tidak dikenal');
      f.got += data.byteLength;
      if (f.got > f.size) throw new Error('ukuran file melebihi yang diumumkan');
      f.parts.push(data);
    },
    fileEnd: async (id) => {
      const f = files.get(id);
      if (!f) return null;
      files.delete(id);
      const url = URL.createObjectURL(new Blob(f.parts));
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return null;
    },
    fileAbort: async (id) => { files.delete(id); },
    fileShow: async () => {},
  };
})();
