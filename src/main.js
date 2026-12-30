const { app, BrowserWindow, Menu, Notification, clipboard, desktopCapturer, ipcMain, screen, session: electronSession } = require('electron');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { newCode, parseCode } = require('./code');
const { Meet } = require('./meet');
const { Input, listOutputs, poke } = require('./input');

const LINUX = process.platform === 'linux';
const RING_SECONDS = 60;

// Lets two computers on the same network find each other directly. The addresses
// only ever travel inside the encrypted messages.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

app.setAppUserModelId('io.github.unywhat.swapseat'); // Windows notifications need this

let win;
let meet;
let myCode;
let myRoom;
// The one session this app can be in:
// { role: 'host'|'viewer', phase: 'asking'|'ringing'|'starting'|'live', me, them, room, ... }
let current = null;

const newId = () => crypto.randomBytes(16).toString('hex');
const ui = (event, data) => { if (win && !win.isDestroyed()) win.webContents.send(event, data); };
const cleanName = (n) => String(n || '').replace(/[\p{C}]/gu, '').trim().slice(0, 40) || 'Someone';

function myName() {
  try { return cleanName(os.userInfo().username); } catch { return 'Someone'; }
}

// ---- being visited -------------------------------------------------------

function openMyRoom() {
  myRoom?.leave();
  myCode = newCode();
  myRoom = meet.join(myCode, onMyRoomMessage);
  ui('code', myCode);
}

function onMyRoomMessage(msg) {
  if (msg.t === 'hello' && typeof msg.from === 'string') {
    if (current?.role === 'host' && current.them === msg.from) {
      if (current.phase === 'asking') current.send({ t: 'ringing' });
      return;
    }
    if (current) return myRoom.send({ t: 'busy', to: msg.from });
    startAsking(msg);
    return;
  }
  if (current?.role !== 'host' || msg.from !== current.them) return;
  if (msg.t !== 'bye' && msg.to !== current.me) return;
  if (msg.t === 'answer' && current.phase === 'starting') ui('answer', msg.sdp);
  if (msg.t === 'bye') endSession(current.phase === 'asking' ? 'They stopped asking.' : 'They left.', false);
}

async function startAsking(msg) {
  const me = newId();
  const room = myRoom;
  const s = current = {
    role: 'host', phase: 'asking', me, them: msg.from, name: cleanName(msg.name), control: false,
    send: (m) => room.send({ ...m, from: me, to: msg.from }),
  };
  s.send({ t: 'ringing' });
  s.timer = setTimeout(() => endSession('You did not answer in time.'), RING_SECONDS * 1000);
  s.screens = await getScreens();
  if (current !== s) return;
  ui('ask', { name: s.name, screens: s.screens.map(({ id, label }) => ({ id, label })), linux: LINUX });
  win.show();
  win.flashFrame(true);
  new Notification({ title: 'SwapSeat', body: `${s.name} wants to see this computer` }).show();
}

async function getScreens() {
  if (LINUX) {
    return (await listOutputs()).map((o) => ({
      id: o.name, label: `${o.name} (${o.width}×${o.height})`, args: ['--output', o.name],
    }));
  }
  return screen.getAllDisplays().map((d, i) => {
    const r = screen.dipToScreenRect(null, d.bounds);
    return {
      id: String(d.id),
      label: `Screen ${i + 1} (${r.width}×${r.height})`,
      args: ['--rect', r.x, r.y, r.width, r.height].map(String),
    };
  });
}

function setControl(on) {
  const s = current;
  if (s?.role !== 'host') return;
  s.input?.stop();
  s.input = null;
  s.control = Boolean(on) && Boolean(s.screen);
  if (s.control) {
    s.input = new Input(s.screen.args, (text) => {
      if (current !== s) return;
      s.input = null;
      s.control = false;
      ui('control', { on: false, error: text });
    });
  }
  ui('control', { on: s.control });
}

// ---- visiting ------------------------------------------------------------

function visit(text) {
  const code = parseCode(text);
  if (!code) return 'That code is not complete. It has 16 letters and numbers.';
  if (code === parseCode(myCode)) return 'That is your own code. Type the one your friend sees.';
  if (current) return 'You are already in a session.';
  if (!meet.online) return 'Not online yet. Check your internet connection.';

  const me = newId();
  const s = current = { role: 'viewer', phase: 'ringing', me, them: null };
  const room = s.room = meet.join(code, (msg) => {
    if (current !== s || msg.to !== me) return;
    if (msg.t === 'busy') return endSession('They are in another session right now.', false);
    if (typeof msg.from !== 'string') return;
    if (msg.t === 'ringing' && !s.them) {
      s.them = msg.from;
      clearInterval(s.repeat);
      clearTimeout(s.timer);
      s.timer = setTimeout(() => endSession('They did not answer.'), (RING_SECONDS + 5) * 1000);
      ui('visiting', { text: 'Waiting for them to say yes…' });
    }
    if (msg.from !== s.them) return;
    if (msg.t === 'offer' && s.phase === 'ringing') {
      s.phase = 'starting';
      s.timer = replaceTimer(s, 45, 'Could not connect the two computers directly.');
      ui('offer', msg.sdp);
    }
    if (msg.t === 'bye') endSession(cleanReason(msg.why), false);
  });
  s.send = (m) => room.send({ ...m, from: me, to: s.them });
  const hello = () => room.send({ t: 'hello', from: me, name: myName() });
  hello();
  s.repeat = setInterval(hello, 3000);
  s.timer = setTimeout(() => endSession('Nobody answered. Check the code, and that SwapSeat is open on their computer.'), 20000);
  ui('visiting', { text: 'Looking for that computer…' });
  return null;
}

const REASONS = { no: 'They said no.', stopped: 'They stopped sharing.', failed: 'Sharing did not start on their computer.' };
const cleanReason = (why) => (Object.hasOwn(REASONS, why) ? REASONS[why] : 'The session ended.');

function replaceTimer(s, seconds, text) {
  clearTimeout(s.timer);
  return setTimeout(() => { if (current === s) endSession(text); }, seconds * 1000);
}

// Windows: while someone visits, stay visible as a small window in the corner.
let normalBounds = null;

function tuckAway() {
  if (LINUX) return; // the desktop decides where windows go
  if (win.isMinimized()) win.restore();
  if (win.isMaximized()) win.unmaximize();
  normalBounds = win.getBounds();
  const area = screen.getDisplayMatching(normalBounds).workArea;
  const [width, height] = [440, 290];
  win.setMinimumSize(width, height);
  win.setBounds({ x: area.x + area.width - width - 16, y: area.y + 16, width, height });
  win.setAlwaysOnTop(true);
}

function comeBack() {
  if (!normalBounds) return;
  win.setAlwaysOnTop(false);
  win.setBounds(normalBounds);
  win.setMinimumSize(420, 420);
  normalBounds = null;
}

// ---- both ----------------------------------------------------------------

function endSession(text, tell = true, why = 'stopped') {
  const s = current;
  if (!s) return;
  current = null;
  clearTimeout(s.timer);
  clearInterval(s.repeat);
  s.input?.stop();
  if (tell) s.send({ t: 'bye', why });
  if (s.room) setTimeout(() => s.room.leave(), 1000); // let the goodbye go out first
  if (win && !win.isDestroyed()) {
    win.setFullScreen(false);
    comeBack();
    win.flashFrame(false);
  }
  ui('ended', text || '');
}

function handle(name, fn) {
  ipcMain.handle(name, (event, ...args) => {
    if (event.senderFrame !== win.webContents.mainFrame) throw new Error('refused');
    return fn(...args);
  });
}

handle('init', () => ({ code: myCode, online: meet.online }));
handle('new-code', () => { if (!current) openMyRoom(); });
handle('copy-code', () => clipboard.writeText(myCode));
handle('visit', visit);
handle('end', () => endSession(''));
// The direct connection closed. The other app normally says why; give that a moment.
handle('dropped', () => {
  const s = current;
  if (!s) return;
  s.input?.stop();
  s.input = null;
  s.control = false;
  s.timer = replaceTimer(s, 2, 'The connection was lost.');
});
handle('deny', () => endSession('', true, 'no'));
handle('failed', (text) => endSession(String(text), true, 'failed'));
handle('allow', ({ screenId, control }) => {
  const s = current;
  if (s?.role !== 'host' || s.phase !== 'asking') return false;
  s.phase = 'starting';
  s.wantControl = Boolean(control);
  s.screen = s.screens.find((x) => x.id === screenId) || s.screens[0];
  clearTimeout(s.timer); // choosing a screen may take a while
  return true;
});
handle('offer', (sdp) => {
  if (current?.role !== 'host' || current.phase !== 'starting') return;
  current.timer = replaceTimer(current, 45, 'Could not connect the two computers directly.');
  current.send({ t: 'offer', sdp });
});
handle('answer', (sdp) => { if (current?.role === 'viewer') current.send({ t: 'answer', sdp }); });
handle('live', () => {
  const s = current;
  if (!s || s.phase !== 'starting') return;
  clearTimeout(s.timer);
  s.phase = 'live';
  if (s.role === 'host') {
    tuckAway();
    if (LINUX && s.screen) poke(s.screen.id);
    setControl(s.wantControl);
  }
});
handle('control', setControl);
handle('fullscreen', (on) => win.setFullScreen(on ?? !win.isFullScreen()));

ipcMain.on('input', (event, msg) => {
  if (event.senderFrame === win.webContents.mainFrame && current?.control) current.input?.send(msg);
});

async function pickSource(request, callback) {
  const s = current;
  let source;
  if (s?.role === 'host' && s.phase === 'starting') {
    // On Linux this opens the desktop's own "share screen" window.
    const sources = await desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => []);
    source = LINUX ? sources[0] : sources.find((x) => x.display_id === s.screen?.id);
    if (current !== s) source = null;
  }
  try { callback(source ? { video: source } : {}); } catch { /* reported to the page as an error */ }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const ses = electronSession.defaultSession;
  ses.setDisplayMediaRequestHandler(pickSource);
  const allowed = ['display-capture', 'media', 'fullscreen', 'keyboardLock'];
  ses.setPermissionRequestHandler((_wc, permission, done) => done(allowed.includes(permission)));

  win = new BrowserWindow({
    width: 900, height: 640, minWidth: 420, minHeight: 420,
    backgroundColor: '#14171c', title: 'SwapSeat', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('enter-full-screen', () => ui('fullscreen', true));
  win.on('leave-full-screen', () => ui('fullscreen', false));

  meet = new Meet((online) => ui('online', online));
  openMyRoom();
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
});

let quitting = false;
app.on('window-all-closed', () => {
  if (quitting) return;
  quitting = true;
  endSession('');
  setTimeout(() => { meet?.close(); app.quit(); }, 400);
});
