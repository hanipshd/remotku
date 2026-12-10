// Remotku - proses utama (main process)
// Tugas: jendela aplikasi, pengaturan, izin macOS, injeksi mouse/keyboard,
// verifikasi kata sandi, dan penyimpanan file yang diterima.
const {
  app, BrowserWindow, ipcMain, desktopCapturer, session, screen,
  systemPreferences, powerSaveBlocker, Menu, shell,
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

if (process.env.REMOTKU_USER_DATA) app.setPath('userData', process.env.REMOTKU_USER_DATA);

// ---------- Pengaturan ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const newId = () => String(crypto.randomInt(100000000, 1000000000));
function newPassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 10; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
}
let settings = null;
function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (_) {}
  settings = {
    id: /^\d{9}$/.test(s.id || '') ? s.id : newId(),
    password: typeof s.password === 'string' && s.password.length >= 6 ? s.password : newPassword(),
    turnUrl: s.turnUrl || '',
    turnUser: s.turnUser || '',
    turnPass: s.turnPass || '',
    serverUrl: s.serverUrl || '',
  };
  saveSettings();
}
function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), { mode: 0o600 });
}

// ---------- Injeksi input (mouse & keyboard) ----------
let nut = null;
let nutError = null;
function loadNut() {
  if (nut || nutError) return;
  try {
    nut = require('@nut-tree-fork/nut-js');
    nut.mouse.config.autoDelayMs = 0;
    nut.mouse.config.mouseSpeed = 100000;
    nut.keyboard.config.autoDelayMs = 0;
  } catch (e) {
    nutError = e.message;
  }
}

// KeyboardEvent.code (browser) -> nama tombol nut-js
const KEYMAP = {
  Escape: 'Escape', Backquote: 'Grave', Minus: 'Minus', Equal: 'Equal', Backspace: 'Backspace',
  Tab: 'Tab', BracketLeft: 'LeftBracket', BracketRight: 'RightBracket', Backslash: 'Backslash',
  CapsLock: 'CapsLock', Semicolon: 'Semicolon', Quote: 'Quote', Enter: 'Return',
  ShiftLeft: 'LeftShift', ShiftRight: 'RightShift', Comma: 'Comma', Period: 'Period', Slash: 'Slash',
  ControlLeft: 'LeftControl', ControlRight: 'RightControl', AltLeft: 'LeftAlt', AltRight: 'RightAlt',
  MetaLeft: 'LeftSuper', MetaRight: 'RightSuper', Space: 'Space',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Insert: 'Insert', Home: 'Home', PageUp: 'PageUp', Delete: 'Delete', End: 'End', PageDown: 'PageDown',
  NumpadAdd: 'Add', NumpadSubtract: 'Subtract', NumpadMultiply: 'Multiply', NumpadDivide: 'Divide',
  NumpadDecimal: 'Decimal', NumpadEnter: 'Enter', NumLock: 'NumLock',
  PrintScreen: 'Print', ScrollLock: 'ScrollLock', Pause: 'Pause', ContextMenu: 'Menu',
};
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') KEYMAP['Key' + c] = c;
for (let i = 0; i <= 9; i++) { KEYMAP['Digit' + i] = 'Num' + i; KEYMAP['Numpad' + i] = 'NumPad' + i; }
for (let i = 1; i <= 24; i++) KEYMAP['F' + i] = 'F' + i;

let controlActive = false;
let sleepBlocker = null;
const pressedKeys = new Set();
const pressedButtons = new Set();
const skipUp = new Set();
const queue = [];
let working = false;

function toScreenPoint(nx, ny) {
  const d = screen.getPrimaryDisplay();
  const clamp = (v) => Math.min(1, Math.max(0, Number(v) || 0));
  let p = {
    x: Math.round(d.bounds.x + clamp(nx) * (d.bounds.width - 1)),
    y: Math.round(d.bounds.y + clamp(ny) * (d.bounds.height - 1)),
  };
  if (process.platform === 'win32') p = screen.dipToScreenPoint(p);
  return new nut.Point(p.x, p.y);
}
function button(b) {
  return [nut.Button.LEFT, nut.Button.MIDDLE, nut.Button.RIGHT][b] ?? nut.Button.LEFT;
}
async function releaseAll() {
  if (!nut) return;
  for (const k of [...pressedKeys]) { try { await nut.keyboard.releaseKey(nut.Key[k]); } catch (_) {} }
  for (const b of [...pressedButtons]) { try { await nut.mouse.releaseButton(button(b)); } catch (_) {} }
  pressedKeys.clear(); pressedButtons.clear(); skipUp.clear();
}
async function applyInput(e) {
  switch (e.k) {
    case 'mm':
      await nut.mouse.setPosition(toScreenPoint(e.x, e.y));
      break;
    case 'md':
      await nut.mouse.setPosition(toScreenPoint(e.x, e.y));
      // macOS hanya mengenali klik ganda bila event-nya ditandai sebagai klik ganda
      if (process.platform === 'darwin' && e.b === 0 && e.n === 2) {
        await nut.mouse.doubleClick(nut.Button.LEFT);
        skipUp.add(0);
      } else {
        await nut.mouse.pressButton(button(e.b));
        pressedButtons.add(e.b);
      }
      break;
    case 'mu':
      if (skipUp.delete(e.b)) break;
      await nut.mouse.setPosition(toScreenPoint(e.x, e.y));
      await nut.mouse.releaseButton(button(e.b));
      pressedButtons.delete(e.b);
      break;
    case 'wh': {
      const dy = Math.round(Number(e.dy) || 0), dx = Math.round(Number(e.dx) || 0);
      if (dy > 0) await nut.mouse.scrollDown(Math.min(dy, 2000));
      else if (dy < 0) await nut.mouse.scrollUp(Math.min(-dy, 2000));
      if (dx > 0) await nut.mouse.scrollRight(Math.min(dx, 2000));
      else if (dx < 0) await nut.mouse.scrollLeft(Math.min(-dx, 2000));
      break;
    }
    case 'kd': {
      const name = KEYMAP[e.c];
      if (!name || nut.Key[name] === undefined) break;
      await nut.keyboard.pressKey(nut.Key[name]);
      pressedKeys.add(name);
      break;
    }
    case 'ku': {
      const name = KEYMAP[e.c];
      if (!name || nut.Key[name] === undefined) break;
      await nut.keyboard.releaseKey(nut.Key[name]);
      pressedKeys.delete(name);
      break;
    }
    case 'rel':
      await releaseAll();
      break;
  }
}
async function drain() {
  if (working) return;
  working = true;
  while (queue.length) {
    const e = queue.shift();
    if (!controlActive) break;
    try { await applyInput(e); } catch (_) {}
  }
  queue.length = 0;
  working = false;
}
ipcMain.on('input', (_ev, e) => {
  if (!controlActive || !nut || !e || typeof e !== 'object') return;
  // gabungkan gerakan mouse yang menumpuk supaya tidak tertinggal
  if (e.k === 'mm' && queue.length && queue[queue.length - 1].k === 'mm') queue[queue.length - 1] = e;
  else queue.push(e);
  drain();
});

ipcMain.handle('host:start', () => {
  loadNut();
  controlActive = true;
  if (sleepBlocker === null) sleepBlocker = powerSaveBlocker.start('prevent-display-sleep');
  const d = screen.getPrimaryDisplay();
  return { inputOk: !!nut, inputError: nutError, platform: process.platform, w: d.bounds.width, h: d.bounds.height };
});
ipcMain.handle('host:stop', async () => {
  controlActive = false;
  await releaseAll();
  if (sleepBlocker !== null) { powerSaveBlocker.stop(sleepBlocker); sleepBlocker = null; }
});

// ---------- Autentikasi (challenge-response, kata sandi tidak pernah dikirim) ----------
const hmac = (password, nonce) => crypto.createHmac('sha256', String(password)).update(String(nonce)).digest('hex');
let failures = 0;
let lockedUntil = 0;
ipcMain.handle('auth:nonce', () => crypto.randomBytes(24).toString('hex'));
ipcMain.handle('auth:hmac', (_e, password, nonce) => hmac(password, nonce));
ipcMain.handle('auth:verify', (_e, nonce, mac) => {
  if (Date.now() < lockedUntil) return { ok: false, locked: true };
  const expected = Buffer.from(hmac(settings.password, nonce), 'hex');
  let given = Buffer.alloc(0);
  try { given = Buffer.from(String(mac), 'hex'); } catch (_) {}
  const ok = given.length === expected.length && crypto.timingSafeEqual(given, expected);
  if (ok) { failures = 0; return { ok: true }; }
  failures += 1;
  if (failures >= 5) { failures = 0; lockedUntil = Date.now() + 5 * 60 * 1000; return { ok: false, locked: true }; }
  return { ok: false, locked: false };
});

// ---------- Pengaturan & izin ----------
ipcMain.handle('settings:get', () => ({ ...settings, platform: process.platform }));
ipcMain.handle('settings:set', (_e, patch) => {
  for (const k of ['turnUrl', 'turnUser', 'turnPass', 'serverUrl']) {
    if (typeof patch?.[k] === 'string') settings[k] = patch[k].trim();
  }
  saveSettings();
  return { ...settings, platform: process.platform };
});
ipcMain.handle('settings:new-password', () => { settings.password = newPassword(); saveSettings(); return settings.password; });
ipcMain.handle('settings:new-id', () => { settings.id = newId(); saveSettings(); return settings.id; });

ipcMain.handle('perm:status', () => {
  if (process.platform !== 'darwin') return { screen: true, accessibility: true, mac: false };
  return {
    mac: true,
    screen: systemPreferences.getMediaAccessStatus('screen') === 'granted',
    accessibility: systemPreferences.isTrustedAccessibilityClient(false),
  };
});
ipcMain.handle('perm:ask-accessibility', () => {
  if (process.platform === 'darwin') systemPreferences.isTrustedAccessibilityClient(true);
});
ipcMain.handle('perm:open-screen', () => {
  if (process.platform === 'darwin') {
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  }
});

// ---------- Penerimaan file (disimpan ke folder Downloads) ----------
const incoming = new Map();
const savedPaths = new Set();
let fileSeq = 0;
function uniquePath(dir, name) {
  const safe = path.basename(String(name)).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 200) || 'file';
  const ext = path.extname(safe), base = path.basename(safe, ext);
  let p = path.join(dir, safe);
  for (let i = 1; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}
ipcMain.handle('file:begin', async (_e, name, size) => {
  const p = uniquePath(app.getPath('downloads'), name);
  const fh = await fs.promises.open(p, 'wx');
  const id = ++fileSeq;
  incoming.set(id, { fh, path: p, size: Number(size) || 0, got: 0 });
  return id;
});
ipcMain.handle('file:chunk', async (_e, id, data) => {
  const f = incoming.get(id);
  if (!f) throw new Error('transfer tidak dikenal');
  const buf = Buffer.from(data);
  f.got += buf.length;
  if (f.got > f.size) throw new Error('ukuran file melebihi yang diumumkan');
  await f.fh.write(buf);
});
ipcMain.handle('file:end', async (_e, id) => {
  const f = incoming.get(id);
  if (!f) return null;
  incoming.delete(id);
  await f.fh.close();
  savedPaths.add(f.path);
  return f.path;
});
ipcMain.handle('file:abort', async (_e, id) => {
  const f = incoming.get(id);
  if (!f) return;
  incoming.delete(id);
  try { await f.fh.close(); } catch (_) {}
  try { await fs.promises.unlink(f.path); } catch (_) {}
});
ipcMain.handle('file:show', (_e, p) => { if (savedPaths.has(p)) shell.showItemInFolder(p); });

// ---------- Jendela ----------
function createWindow() {
  const win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 760, minHeight: 560,
    backgroundColor: '#12141a', title: 'Remotku',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false, // tetap mengirim layar walau jendela diminimalkan
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  loadSettings();
  // Menu bawaan dimatikan di Windows/Linux supaya Ctrl+R, Ctrl+W, dll. diteruskan ke komputer jarak jauh
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);

  // Tangkapan layar: selalu layar utama, tanpa dialog pemilih
  session.defaultSession.setDisplayMediaRequestHandler((_req, cb) => {
    desktopCapturer.getSources({ types: ['screen'] }).then((sources) => {
      const primary = String(screen.getPrimaryDisplay().id);
      const src = sources.find((s) => s.display_id === primary) || sources[0];
      if (src) cb({ video: src }); else cb({});
    }).catch(() => { try { cb({}); } catch (_) {} });
  });
  // Tolak semua permintaan izin web lain (kamera, mikrofon, dll.)
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media' || perm === 'display-capture'));

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { controlActive = false; });
