// Remotku - logika tampilan: koneksi WebRTC (lewat PeerJS), sesi host/pengendali, transfer file
(() => {
  'use strict';
  const api = window.remotku;
  const WEB = !!api.isWeb;   // dibuka di browser: hanya bisa mengendalikan
  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const PREFIX = 'remotku-';
  const CHUNK = 12 * 1024;        // ukuran potongan file per pesan
  const READ_BLOCK = 64 * CHUNK;  // ukuran sekali baca dari disk
  const SCROLL_SCALE = 1;         // ubah bila scroll terasa terlalu cepat/lambat

  let settings = null;
  let peer = null;
  let online = false;
  let host = null;    // sesi saat komputer ini dikendalikan: {conn, call, stream, fileConn}
  let viewer = null;  // sesi saat kita mengendalikan:        {conn, hostPeer, call, fileConn, ready, fail}
  let passShown = false;

  const video = $('#remoteVideo');
  const fmtId = (id) => id.replace(/(\d{3})(?=\d)/g, '$1 ');
  const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB`
    : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);

  // ---------------- Koneksi ke server sinyal ----------------
  function peerOptions() {
    const iceServers = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
    const turn = turnServer(settings.turnUrl, settings.turnUser, settings.turnPass);
    if (turn) iceServers.push(turn);
    const o = { debug: 1, config: { iceServers } };
    if (settings.serverUrl) {
      try {
        const u = new URL(settings.serverUrl);
        const secure = u.protocol === 'wss:' || u.protocol === 'https:';
        o.host = u.hostname;
        o.port = Number(u.port) || (secure ? 443 : 80);
        o.path = u.pathname || '/';
        o.secure = secure;
      } catch (_) { /* alamat tidak valid: pakai server bawaan */ }
    }
    return o;
  }
  function turnServer(url, user, pass) {
    const urls = String(url || '').split(/[\s,]+/).filter(Boolean);
    return urls.length ? { urls, username: String(user || '').trim(), credential: String(pass || '').trim() } : null;
  }

  // Uji server TURN: minta alamat relay dari server; berhasil = kredensial benar dan server terjangkau
  async function testTurn() {
    const out = $('#turnTestMsg');
    const server = turnServer($('#turnUrl').value, $('#turnUser').value, $('#turnPass').value);
    if (!server) { out.textContent = 'Isi alamat server TURN dulu.'; out.className = 'msg bad'; return; }
    out.textContent = 'Menguji…'; out.className = 'msg';
    const results = [];
    for (const url of server.urls) {
      let pc;
      try {
        pc = new RTCPeerConnection({ iceServers: [{ ...server, urls: url }], iceTransportPolicy: 'relay' });
      } catch (e) { results.push({ url, ok: false, why: 'alamat tidak valid' }); continue; }
      let ok = false; const codes = new Set();
      pc.onicecandidate = (e) => { if (e.candidate && / relay /.test(e.candidate.candidate)) ok = true; };
      pc.onicecandidateerror = (e) => codes.add(e.errorCode);
      pc.createDataChannel('tes');
      await pc.setLocalDescription(await pc.createOffer());
      for (let i = 0; i < 40 && !ok && pc.iceGatheringState !== 'complete'; i++) await sleep(250);
      pc.close();
      let why = '';
      if (!ok) {
        if (codes.has(401)) why = 'nama pengguna atau kata sandi TURN ditolak';
        else if (codes.size) why = 'server menolak (kode ' + [...codes].join(', ') + ')';
        else why = 'server tidak bisa dihubungi dari jaringan ini';
      }
      results.push({ url, ok, why });
    }
    const good = results.filter((r) => r.ok);
    out.className = 'msg' + (good.length ? '' : ' bad');
    out.textContent = results.map((r) => (r.ok ? '✓ ' : '✗ ') + r.url + (r.ok ? ' — berfungsi' : ' — ' + r.why)).join('\n');
    if (good.length) out.textContent += '\nKlik "Simpan & sambung ulang" agar dipakai.';
  }

  function setOnline(v, text) {
    online = v;
    const el = $('#net');
    el.textContent = text || (v ? 'Online — siap dihubungi' : 'Offline — mencoba menyambung…');
    el.className = 'pill ' + (v ? 'on' : 'off');
  }
  function startPeer() {
    if (peer && !peer.destroyed) { try { peer.destroy(); } catch (_) {} }
    setOnline(false, 'Menghubungkan ke server…');
    const p = new Peer(PREFIX + settings.id, peerOptions());
    peer = p;
    p.on('open', () => { if (peer === p) setOnline(true); });
    p.on('disconnected', () => {
      if (peer !== p) return;
      setOnline(false);
      setTimeout(() => { if (peer === p && !p.destroyed && p.disconnected) p.reconnect(); }, 3000);
    });
    p.on('error', async (err) => {
      if (peer !== p) return;
      if (err.type === 'unavailable-id') {      // ID kebetulan dipakai orang lain: buat ID baru
        settings.id = await api.newId();
        renderIdentity();
        startPeer();
        return;
      }
      if (err.type === 'peer-unavailable') {
        if (viewer && !viewer.ready) viewer.fail('ID tidak ditemukan, atau komputer tujuan sedang offline.');
        return;
      }
      if (p.destroyed) { setOnline(false); setTimeout(() => { if (peer === p) startPeer(); }, 5000); }
    });
    p.on('connection', onConnection);
    p.on('call', onCall);
  }

  // ---------------- Sisi HOST (komputer yang dikendalikan) ----------------
  function onConnection(conn) {
    if (WEB) { conn.on('open', () => { try { conn.send({ t: 'error', msg: 'Tujuan adalah versi web, yang hanya bisa mengendalikan, tidak bisa dikendalikan.' }); } catch (_) {} setTimeout(() => conn.close(), 500); }); return; }
    if (conn.label === 'ctl') return hostCtl(conn);
    if (conn.label === 'file' && host && host.conn.peer === conn.peer && !host.fileConn) {
      host.fileConn = conn;
      wireFileConn(conn);
      return;
    }
    conn.on('open', () => conn.close());
  }
  function hostCtl(conn) {
    let stage = 'new';
    let nonce = null;
    const reject = (msg) => { try { conn.send(msg); } catch (_) {} setTimeout(() => conn.close(), 500); };
    const timer = setTimeout(() => { if (stage !== 'ok') conn.close(); }, 20000);
    conn.on('open', async () => {
      if (WEB || host || viewer) return reject({ t: 'busy' });
      nonce = await api.nonce();
      stage = 'challenge';
      conn.send({ t: 'challenge', nonce });
    });
    conn.on('data', async (m) => {
      if (!m || typeof m !== 'object') return;
      if (stage === 'challenge' && m.t === 'auth') {
        stage = 'verifying';
        const r = await api.verify(nonce, m.mac);
        if (!r.ok) return reject({ t: 'auth-fail', locked: !!r.locked });
        if (host || viewer) return reject({ t: 'busy' });
        stage = 'ok';
        clearTimeout(timer);
        startHost(conn);
      } else if (stage === 'ok' && host && host.conn === conn) {
        if (m.t === 'in') api.input(m.e);
        else if (m.t === 'bye') endHost();
      }
    });
    const closed = () => { clearTimeout(timer); if (host && host.conn === conn) endHost(); };
    conn.on('close', closed);
    conn.on('error', closed);
  }
  async function startHost(conn) {
    host = { conn, call: null, stream: null, fileConn: null };
    try {
      const info = await api.hostStart();
      const stream = await navigator.mediaDevices.getDisplayMedia({
        audio: false,
        video: { frameRate: { ideal: 30, max: 30 }, width: { max: 1920 }, height: { max: 1200 } },
      });
      if (!host || host.conn !== conn) { stream.getTracks().forEach((t) => t.stop()); return; }
      host.stream = stream;
      const track = stream.getVideoTracks()[0];
      try { track.contentHint = 'detail'; } catch (_) {}   // utamakan ketajaman teks
      track.addEventListener('ended', () => { if (host && host.conn === conn) endHost(); });
      conn.send({ t: 'auth-ok', platform: info.platform, inputOk: info.inputOk });
      host.call = peer.call(conn.peer, stream);
      tuneSender(host.call);
      $('#hostBannerNote').textContent = info.inputOk ? '' : ' Kontrol mouse/keyboard tidak tersedia: ' + (info.inputError || '');
      $('#hostBanner').hidden = false;
      $('#hostFiles').hidden = false;
    } catch (e) {
      try { conn.send({ t: 'error', msg: 'Komputer tujuan gagal membagikan layar (periksa izin Perekaman Layar): ' + e.message }); } catch (_) {}
      endHost(600);
      refreshPerms();
    }
  }
  function tuneSender(call) {
    setTimeout(() => {
      const pc = call && call.peerConnection;
      if (!pc) return;
      for (const s of pc.getSenders()) {
        if (!s.track || s.track.kind !== 'video') continue;
        const p = s.getParameters();
        if (!p.encodings || !p.encodings.length) p.encodings = [{}];
        p.encodings[0].maxBitrate = 6000000;
        p.degradationPreference = 'maintain-resolution';
        s.setParameters(p).catch(() => {});
      }
    }, 1500);
  }
  function endHost(delay = 0) {
    if (!host) return;
    const h = host;
    host = null;
    api.hostStop();
    if (h.stream) h.stream.getTracks().forEach((t) => t.stop());
    $('#hostBanner').hidden = true;
    const close = () => {
      try { h.call && h.call.close(); } catch (_) {}
      try { h.fileConn && h.fileConn.close(); } catch (_) {}
      try { h.conn.close(); } catch (_) {}
    };
    if (delay) setTimeout(close, delay); else close();
  }

  // ---------------- Sisi PENGENDALI (viewer) ----------------
  function setConnectMsg(text, bad = true) {
    const el = $('#connectMsg');
    el.textContent = text || '';
    el.className = 'msg' + (text && bad ? ' bad' : '');
  }
  function startViewer(id, password) {
    const hostPeer = PREFIX + id;
    const conn = peer.connect(hostPeer, { label: 'ctl', serialization: 'json', reliable: true });
    const fail = (text) => {
      if (!viewer || viewer.conn !== conn) return;
      endViewer();
      setConnectMsg(text);
    };
    viewer = { conn, hostPeer, id, call: null, fileConn: null, ready: false, fail };
    $('#btnConnect').disabled = true;
    setConnectMsg('Menghubungkan…', false);
    const timer = setTimeout(() => {
      if (viewer && viewer.conn === conn && !viewer.ready) {
        fail('Tidak dapat tersambung. Bila kedua perangkat berada di jaringan berbeda, coba isi server TURN di Pengaturan lanjutan.');
      }
    }, 30000);
    conn.on('data', async (m) => {
      if (!m || typeof m !== 'object' || !viewer || viewer.conn !== conn) return;
      switch (m.t) {
        case 'challenge':
          conn.send({ t: 'auth', mac: await api.hmac(password, String(m.nonce)) });
          break;
        case 'auth-ok':
          clearTimeout(timer);
          viewer.ready = true;
          enterViewer(m);
          break;
        case 'auth-fail':
          fail(m.locked ? 'Terlalu banyak percobaan salah. Coba lagi 5 menit lagi.' : 'Kata sandi salah.');
          break;
        case 'busy':
          fail('Komputer tujuan sedang dipakai sesi lain.');
          break;
        case 'error':
          fail(String(m.msg || 'Terjadi kesalahan di komputer tujuan.'));
          break;
      }
    });
    conn.on('close', () => {
      clearTimeout(timer);
      fail(viewer && viewer.ready ? 'Sambungan terputus.' : 'Sambungan ditutup oleh komputer tujuan.');
    });
    conn.on('error', (e) => { clearTimeout(timer); fail('Gagal tersambung: ' + e.message); });
  }
  function onCall(call) {
    if (!viewer || call.peer !== viewer.hostPeer) { call.close(); return; }
    viewer.call = call;
    call.answer();
    call.on('stream', (stream) => {
      video.srcObject = stream;
      video.play().catch(() => {});
      $('#waiting').hidden = true;
    });
  }
  function enterViewer(m) {
    const remoteIsMac = m.platform === 'darwin';
    $('#viewerTitle').textContent = 'Terhubung ke ' + fmtId(viewer.id) + (m.inputOk ? '' : ' (hanya melihat)');
    $('#ctrlAsCmd').checked = remoteIsMac && settings.platform !== 'darwin';
    $('#ctrlAsCmd').parentElement.hidden = !remoteIsMac;
    document.querySelectorAll('[data-combo]').forEach((b) => { b.hidden = !remoteIsMac; });
    $('#waiting').hidden = false;
    $('#home').hidden = true;
    $('#viewer').hidden = false;
    setConnectMsg('');
    viewer.fileConn = peer.connect(viewer.hostPeer, { label: 'file', serialization: 'binary', reliable: true });
    wireFileConn(viewer.fileConn);
  }
  function endViewer() {
    if (!viewer) return;
    const v = viewer;
    viewer = null;
    try { if (v.conn.open) { v.conn.send({ t: 'in', e: { k: 'rel' } }); v.conn.send({ t: 'bye' }); } } catch (_) {}
    setTimeout(() => {
      try { v.call && v.call.close(); } catch (_) {}
      try { v.fileConn && v.fileConn.close(); } catch (_) {}
      try { v.conn.close(); } catch (_) {}
    }, 200);
    video.srcObject = null;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    $('#viewer').hidden = true;
    $('#filePanel').hidden = true;
    $('#home').hidden = false;
    $('#btnConnect').disabled = false;
  }

  // ---------------- Menangkap mouse & keyboard di sisi pengendali ----------------
  const sendIn = (e) => { if (viewer && viewer.ready && viewer.conn.open) viewer.conn.send({ t: 'in', e }); };
  function pos(ev) {
    const r = video.getBoundingClientRect();
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || !r.width || !r.height) return null;
    const scale = Math.min(r.width / vw, r.height / vh);   // video ditampilkan dengan object-fit: contain
    const w = vw * scale, h = vh * scale;
    const x = (ev.clientX - r.left - (r.width - w) / 2) / w;
    const y = (ev.clientY - r.top - (r.height - h) / 2) / h;
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  }
  let pendingMove = null;
  const buttonsDown = new Set();
  video.addEventListener('mousemove', (ev) => {
    const p = pos(ev);
    if (!p) return;
    if (!pendingMove) requestAnimationFrame(() => { if (pendingMove) sendIn({ k: 'mm', ...pendingMove }); pendingMove = null; });
    pendingMove = p;
  });
  video.addEventListener('mousedown', (ev) => {
    const p = pos(ev);
    if (!p || ev.button > 2) return;
    ev.preventDefault();
    pendingMove = null;
    buttonsDown.add(ev.button);
    sendIn({ k: 'md', b: ev.button, n: ev.detail, ...p });
  });
  window.addEventListener('mouseup', (ev) => {
    if (!buttonsDown.delete(ev.button)) return;
    const p = pos(ev);
    if (p) sendIn({ k: 'mu', b: ev.button, ...p });
  });
  video.addEventListener('contextmenu', (ev) => ev.preventDefault());
  let wheelAcc = null;
  $('#stage').addEventListener('wheel', (ev) => {
    if (!viewer || ev.target !== video) return;
    ev.preventDefault();
    const unit = ev.deltaMode === 1 ? 40 : 1;
    if (!wheelAcc) {
      wheelAcc = { dx: 0, dy: 0 };
      requestAnimationFrame(() => { sendIn({ k: 'wh', dx: wheelAcc.dx * SCROLL_SCALE, dy: wheelAcc.dy * SCROLL_SCALE }); wheelAcc = null; });
    }
    wheelAcc.dx += ev.deltaX * unit;
    wheelAcc.dy += ev.deltaY * unit;
  }, { passive: false });

  const SWAP = { ControlLeft: 'MetaLeft', ControlRight: 'MetaRight', MetaLeft: 'ControlLeft', MetaRight: 'ControlRight' };
  const mapCode = (code) => ($('#ctrlAsCmd').checked && SWAP[code]) || code;
  const onKey = (kind) => (ev) => {
    if (!viewer || !viewer.ready) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.code) sendIn({ k: kind, c: mapCode(ev.code) });
  };
  window.addEventListener('keydown', onKey('kd'), true);
  window.addEventListener('keyup', onKey('ku'), true);
  window.addEventListener('blur', () => { sendIn({ k: 'rel' }); buttonsDown.clear(); });
  $('#ctrlAsCmd').addEventListener('change', () => sendIn({ k: 'rel' }));
  document.querySelectorAll('[data-combo]').forEach((b) => b.addEventListener('click', async () => {
    const codes = b.dataset.combo.split(',');
    for (const c of codes) sendIn({ k: 'kd', c });
    await sleep(60);
    for (const c of codes.reverse()) sendIn({ k: 'ku', c });
    b.blur();
  }));

  // ---------------- Transfer file ----------------
  const activeFileConn = () => (host && host.fileConn) || (viewer && viewer.fileConn) || null;
  let transferCount = 0;
  function addTransfer(name, size, dir) {
    const list = viewer ? $('#filePanel .transfers') : $('#hostFiles .transfers');
    const li = document.createElement('li');
    const title = document.createElement('div');
    title.className = 'tname';
    title.textContent = (dir === 'out' ? '↑ ' : '↓ ') + name;
    const bar = document.createElement('progress');
    bar.max = Math.max(size, 1);
    bar.value = 0;
    const info = document.createElement('div');
    info.className = 'tinfo';
    info.textContent = `0 / ${fmtSize(size)}`;
    li.append(title, bar, info);
    list.prepend(li);
    if (viewer) { transferCount += 1; $('#fileCount').textContent = `(${transferCount})`; $('#filePanel').hidden = false; }
    return {
      set(bytes) { bar.value = bytes; info.textContent = `${fmtSize(bytes)} / ${fmtSize(size)}`; },
      done(text, savedPath) {
        bar.value = bar.max;
        info.textContent = `${text} · ${fmtSize(size)}`;
        li.classList.add('ok');
        if (savedPath) {
          const btn = document.createElement('button');
          btn.className = 'ghost small';
          btn.textContent = 'Tampilkan di folder';
          btn.addEventListener('click', () => { api.fileShow(savedPath); btn.blur(); });
          info.append(' ', btn);
        }
      },
      fail(text) { info.textContent = 'Gagal: ' + text; li.classList.add('bad'); },
    };
  }
  async function sendOne(file) {
    const conn = activeFileConn();
    const ui = addTransfer(file.name, file.size, 'out');
    if (!conn || !conn.open) { ui.fail('saluran file belum siap'); return; }
    const id = Math.random().toString(36).slice(2);
    try {
      conn.send({ t: 'begin', id, name: file.name, size: file.size });
      let off = 0;
      while (off < file.size) {
        const block = await file.slice(off, off + READ_BLOCK).arrayBuffer();
        for (let i = 0; i < block.byteLength; i += CHUNK) {
          if (!conn.open) throw new Error('sambungan terputus');
          conn.send({ t: 'chunk', id, data: block.slice(i, i + CHUNK) });
          const dc = conn.dataChannel;
          while (dc && dc.readyState === 'open' && dc.bufferedAmount > 1048576) await sleep(10);
        }
        off += block.byteLength;
        ui.set(off);
      }
      conn.send({ t: 'end', id });
      ui.done('Terkirim');
    } catch (e) {
      try { conn.send({ t: 'abort', id }); } catch (_) {}
      ui.fail(e.message);
    }
  }
  let sendChain = Promise.resolve();
  function sendFiles(files) {
    for (const f of files) sendChain = sendChain.then(() => sendOne(f)).catch(() => {});
  }
  function wireFileConn(conn) {
    const rx = new Map();
    let chain = Promise.resolve();
    const toBuffer = (d) => (d instanceof ArrayBuffer ? d : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength));
    async function handle(m) {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'begin') {
        const size = Math.max(0, Number(m.size) || 0);
        const ui = addTransfer(String(m.name), size, 'in');
        try { rx.set(m.id, { fid: await api.fileBegin(String(m.name), size), ui, got: 0 }); } catch (e) { ui.fail(e.message); }
        return;
      }
      const r = rx.get(m.id);
      if (!r) return;
      if (m.t === 'chunk') {
        try {
          const data = toBuffer(m.data);
          await api.fileChunk(r.fid, data);
          r.got += data.byteLength;
          r.ui.set(r.got);
        } catch (e) { rx.delete(m.id); api.fileAbort(r.fid); r.ui.fail(e.message); }
      } else if (m.t === 'end') {
        rx.delete(m.id);
        const saved = await api.fileEnd(r.fid);
        r.ui.done(WEB ? 'Diunduh oleh browser' : 'Tersimpan di Downloads', saved);
      } else if (m.t === 'abort') {
        rx.delete(m.id); api.fileAbort(r.fid); r.ui.fail('dibatalkan pengirim');
      }
    }
    conn.on('data', (m) => { chain = chain.then(() => handle(m)).catch(() => {}); });
    conn.on('close', () => {
      chain = chain.then(() => {
        for (const r of rx.values()) { api.fileAbort(r.fid); r.ui.fail('sambungan terputus'); }
        rx.clear();
      });
    });
  }
  document.querySelectorAll('.btnSend').forEach((b) => b.addEventListener('click', () => { $('#filePicker').click(); b.blur(); }));
  $('#filePicker').addEventListener('change', (ev) => { sendFiles([...ev.target.files]); ev.target.value = ''; });
  window.addEventListener('dragover', (ev) => { ev.preventDefault(); if (host || viewer) document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', (ev) => { if (!ev.relatedTarget) document.body.classList.remove('dragging'); });
  window.addEventListener('drop', (ev) => {
    ev.preventDefault();
    document.body.classList.remove('dragging');
    if ((host || viewer) && ev.dataTransfer && ev.dataTransfer.files.length) sendFiles([...ev.dataTransfer.files]);
  });

  // ---------------- Tombol & formulir ----------------
  // cegah tab tertutup tidak sengaja (mis. Ctrl+W) saat sedang terhubung
  window.addEventListener('beforeunload', (ev) => { if (viewer || host) { ev.preventDefault(); ev.returnValue = ''; } });

  function renderIdentity() {
    $('#myId').textContent = fmtId(settings.id);
    $('#myPass').textContent = passShown ? settings.password : '••••••••••';
    $('#btnShowPass').textContent = passShown ? 'Sembunyikan' : 'Lihat';
  }
  $('#btnShowPass').addEventListener('click', () => { passShown = !passShown; renderIdentity(); });
  $('#btnNewPass').addEventListener('click', async () => { settings.password = await api.newPassword(); passShown = true; renderIdentity(); });
  $('#btnCopyId').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(settings.id); $('#btnCopyId').textContent = 'Tersalin'; } catch (_) {}
    setTimeout(() => { $('#btnCopyId').textContent = 'Salin'; }, 1500);
  });
  $('#connectForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const id = $('#remoteId').value.replace(/\D/g, '');
    const pass = $('#remotePass').value.trim();
    if (id.length !== 9) return setConnectMsg('ID harus 9 angka.');
    if (id === settings.id) return setConnectMsg('Itu ID komputer ini sendiri.');
    if (!pass) return setConnectMsg('Masukkan kata sandi.');
    if (!online) return setConnectMsg('Belum tersambung ke server. Periksa koneksi internet.');
    if (host) return setConnectMsg('Komputer ini sedang dikendalikan. Putuskan dulu sesi tersebut.');
    startViewer(id, pass);
  });
  $('#btnDisconnect').addEventListener('click', () => { endViewer(); setConnectMsg(''); });
  $('#btnKick').addEventListener('click', () => endHost());
  $('#btnFiles').addEventListener('click', (ev) => { $('#filePanel').hidden = !$('#filePanel').hidden; ev.currentTarget.blur(); });
  $('#btnFull').addEventListener('click', async (ev) => {
    ev.currentTarget.blur();
    if (document.fullscreenElement) return document.exitFullscreen();
    await document.documentElement.requestFullscreen().catch(() => {});
    // bila didukung, tangkap juga tombol sistem (Esc, Alt+Tab, dsb.) saat layar penuh
    if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {});
  });
  $('#btnTestTurn').addEventListener('click', () => { testTurn().catch((e) => { $('#turnTestMsg').textContent = 'Gagal menguji: ' + e.message; }); });
  $('#settingsForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (host || viewer) { $('#settingsMsg').textContent = 'Putuskan sesi dulu.'; return; }
    settings = await api.setSettings({
      turnUrl: $('#turnUrl').value, turnUser: $('#turnUser').value,
      turnPass: $('#turnPass').value, serverUrl: $('#serverUrl').value,
    });
    $('#settingsMsg').textContent = 'Tersimpan.';
    setTimeout(() => { $('#settingsMsg').textContent = ''; }, 2000);
    startPeer();
  });

  async function refreshPerms() {
    const p = await api.permStatus();
    $('#perm').hidden = !p.mac || (p.screen && p.accessibility);
    $('#permScreenRow').hidden = p.screen;
    $('#permAccRow').hidden = p.accessibility;
  }
  $('#btnPermScreen').addEventListener('click', () => api.openScreenPrefs());
  $('#btnPermAcc').addEventListener('click', () => api.askAccessibility());
  window.addEventListener('focus', refreshPerms);

  // ---------------- Mulai ----------------
  window.addEventListener('error', (e) => showFatal(e.message));
  function showFatal(msg) {
    const el = $('#net');
    el.textContent = 'Gagal memuat: ' + msg + ' — coba muat ulang halaman';
    el.className = 'pill off';
  }
  (async () => {
    if (!api) throw new Error('komponen aplikasi tidak termuat');
    if (typeof Peer === 'undefined') throw new Error('pustaka PeerJS tidak termuat');
    settings = await api.getSettings();
    if (WEB) document.body.classList.add('web');
    for (const k of ['turnUrl', 'turnUser', 'turnPass', 'serverUrl']) $('#' + k).value = settings[k] || '';
    renderIdentity();
    refreshPerms();
    startPeer();
  })().catch((e) => showFatal(e && e.message ? e.message : String(e)));
})();
