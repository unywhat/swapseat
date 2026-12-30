const $ = (id) => document.getElementById(id);
const { call, on, input } = window.swapseat;

const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const linux = navigator.userAgent.includes('Linux');
const VIEWS = ['home', 'waiting', 'ask', 'hosting', 'viewing'];
let pc = null; // the direct connection to the other computer
let channel = null;
let stream = null;
let friend = '';
let canControl = false;
let swapping = false;

function show(view) {
  for (const v of VIEWS) $(v).hidden = v !== view;
}

function wait(text) {
  $('waiting-text').textContent = text;
  show('waiting');
}

function cleanUp() {
  stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
  if (channel) channel.onclose = null;
  pc?.close();
  pc = channel = stream = null;
  canControl = swapping = false;
  document.body.classList.remove('swap');
  $('swap-hint').hidden = true;
  $('video').srcObject = null;
}

// ---- connection ----------------------------------------------------------

function connect() {
  const mine = pc = new RTCPeerConnection({ iceServers: ICE });
  mine.onconnectionstatechange = () => {
    if (pc !== mine) return;
    if (mine.connectionState === 'disconnected') input(['r']); // never leave a key held down
    if (mine.connectionState === 'failed') {
      call('failed', 'The two computers could not reach each other directly. See “Connection problems” in the README.');
    }
  };
  return mine;
}

/** Waits until this computer's addresses are known, so one message is enough. */
function gathered(conn) {
  return new Promise((resolve) => {
    if (conn.iceGatheringState === 'complete') return resolve();
    conn.addEventListener('icegatheringstatechange', () => {
      if (conn.iceGatheringState === 'complete') resolve();
    });
    setTimeout(resolve, 3000);
  });
}

/** Captures this screen and adds it to the connection. */
async function addScreen(conn) {
  wait(swapping && linux ? 'Choose the screen named SWAPSEAT…' : 'Choose the screen to share…');
  stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false });
  if (pc !== conn) return stream.getTracks().forEach((t) => t.stop());
  wait('Connecting…');
  const [track] = stream.getVideoTracks();
  track.contentHint = 'detail';
  track.onended = () => call('end');
  const sender = conn.addTrack(track, stream);
  const params = sender.getParameters();
  params.degradationPreference = 'balanced';
  for (const e of params.encodings) Object.assign(e, { maxBitrate: 15_000_000, maxFramerate: 60 });
  await sender.setParameters(params);
}

function showTheirScreen(conn) {
  conn.ontrack = (e) => {
    e.receiver.jitterBufferTarget = 0;
    $('video').srcObject = new MediaStream([e.track]);
  };
}

function takeInput(e) {
  if (typeof e.data !== 'string' || e.data.length > 200) return;
  try { input(JSON.parse(e.data)); } catch { /* not input */ }
}

function startSwap() {
  call('live');
  canControl = true;
  at = [0.5, 0.5];
  document.body.classList.add('swap');
  show('viewing');
  $('swap-hint').hidden = false;
  setTimeout(() => { $('swap-hint').hidden = true; }, 8000);
}

function whyNot(err) {
  return err.name === 'NotAllowedError' || err.name === 'AbortError'
    ? 'No screen was chosen, so nothing was shared.' : `Could not share the screen: ${err.message}`;
}

async function share(control) {
  if (!await call('allow', { screenId: $('ask-screen').value, control })) return;
  const conn = connect();
  try {
    if (swapping) showTheirScreen(conn);
    await addScreen(conn);
    if (pc !== conn) return;
    channel = conn.createDataChannel('input');
    channel.onopen = () => {
      if (swapping) return startSwap();
      call('live');
      $('hosting-text').textContent = `${friend} can see this computer`;
      show('hosting');
    };
    channel.onmessage = takeInput;
    channel.onclose = () => call('dropped');
    await conn.setLocalDescription();
    await gathered(conn);
    if (pc === conn) await call('offer', conn.localDescription.sdp);
  } catch (err) {
    if (pc === conn) call('failed', whyNot(err));
  }
}

on('answer', (sdp) => pc?.setRemoteDescription({ type: 'answer', sdp }).catch((e) => call('failed', e.message)));

on('offer', async ({ sdp, swap }) => {
  wait('Connecting…');
  swapping = swap;
  const conn = connect();
  showTheirScreen(conn);
  conn.ondatachannel = (e) => {
    channel = e.channel;
    channel.onopen = () => {
      if (swapping) return startSwap();
      call('live');
      setCanControl(false);
      show('viewing');
      $('video').focus();
    };
    channel.onmessage = swapping ? takeInput : (m) => setCanControl(m.data === 'control');
    channel.onclose = () => call('dropped');
  };
  try {
    await conn.setRemoteDescription({ type: 'offer', sdp });
    if (swapping) await addScreen(conn);
    if (pc !== conn) return;
    await conn.setLocalDescription();
    await gathered(conn);
    if (pc === conn) await call('answer', conn.localDescription.sdp);
  } catch (err) {
    if (pc === conn) call('failed', whyNot(err));
  }
});

// ---- using the other computer --------------------------------------------

function setCanControl(yes) {
  canControl = yes;
  call('using', yes);
  $('viewing-text').textContent = yes ? 'You can use the mouse and keyboard' : 'You can only watch';
}

function send(...msg) {
  if (canControl && channel?.readyState === 'open') channel.send(JSON.stringify(msg));
}

const video = $('video');
let move = null;

/** Pointer position on the other screen as 0..65535, or null on the black bars. */
function position(e) {
  if (!video.videoWidth) return null;
  const box = video.getBoundingClientRect();
  const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
  const w = video.videoWidth * scale;
  const h = video.videoHeight * scale;
  const x = (e.clientX - box.left - (box.width - w) / 2) / w;
  const y = (e.clientY - box.top - (box.height - h) / 2) / h;
  if (x < 0 || y < 0 || x > 1 || y > 1) return null;
  return [Math.round(x * 65535), Math.round(y * 65535)];
}

function flushMove() {
  if (move) send('m', ...move);
  move = null;
}

const held = new Set();
video.addEventListener('pointermove', (e) => {
  if (swapping) return;
  const p = position(e);
  if (!p) return;
  if (!move) setTimeout(flushMove, 8);
  move = p;
});
video.addEventListener('pointerdown', (e) => video.setPointerCapture(e.pointerId));
video.addEventListener('mousedown', (e) => {
  e.preventDefault();
  document.activeElement?.blur();
  const p = position(e);
  if (swapping || !p || e.button > 4) return;
  move = p;
  flushMove();
  held.add(e.button);
  send('b', e.button, 1);
});
video.addEventListener('mouseup', (e) => {
  e.preventDefault();
  flushMove();
  if (held.delete(e.button)) send('b', e.button, 0);
});
video.addEventListener('contextmenu', (e) => e.preventDefault());
video.addEventListener('wheel', (e) => {
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1.2;
  send('w', Math.round(e.deltaX * unit), Math.round(e.deltaY * unit));
}, { passive: false });

// Input the helper took straight from this computer's keyboard and mouse.
let at = [0.5, 0.5]; // the pointer on their screen, for mice that only report movement
on('grabbed', (msg) => {
  if (msg[0] !== 'd') {
    flushMove();
    return send(...msg);
  }
  if (!video.videoWidth) return;
  const clamp = (n) => Math.min(1, Math.max(0, n));
  at = [clamp(at[0] + msg[1] / video.videoWidth), clamp(at[1] + msg[2] / video.videoHeight)];
  if (!move) setTimeout(flushMove, 8);
  move = at.map((n) => Math.round(n * 65535));
});

function onKey(e, down) {
  if (swapping || $('viewing').hidden) return;
  if (e.code === 'F11') {
    e.preventDefault();
    if (down && !e.repeat) call('fullscreen');
    return;
  }
  if (!canControl) return;
  e.preventDefault();
  if (KEYS[e.code]) send('k', KEYS[e.code], down ? 1 : 0);
}
window.addEventListener('keydown', (e) => onKey(e, true), true);
window.addEventListener('keyup', (e) => onKey(e, false), true);
window.addEventListener('blur', () => {
  held.clear();
  if (!swapping) send('r');
});

on('fullscreen', (full) => {
  document.body.classList.toggle('full', full && !$('viewing').hidden);
  // Also pass on keys the system normally keeps, such as Alt+Tab.
  if (full) navigator.keyboard?.lock?.().catch(() => {});
  else navigator.keyboard?.unlock?.();
});

// ---- screens and buttons -------------------------------------------------

on('code', (code) => { $('code').textContent = code; });
on('online', setOnline);
on('visiting', ({ text }) => wait(text));

on('ask', ({ name, screens, swap, problem }) => {
  friend = name;
  swapping = swap;
  $('ask-what').textContent = swap ? 'wants to swap computers' : 'wants to see this computer';
  $('ask-text').textContent = `Only allow this if you know who it is. ${swap
    ? 'They use this computer and can do anything you can do here, while you use theirs. Ctrl+Alt+Shift+Esc swaps back.'
    : 'With control, they can do anything you can do here.'}`;
  $('ask-problem').textContent = problem || '';
  $('allow-swap').hidden = !swap || Boolean(problem);
  $('allow-control').hidden = $('allow-view').hidden = swap;
  $('ask-name').textContent = name;
  $('ask-screen').replaceChildren(...screens.map((s) => new Option(s.label, s.id)));
  $('ask-screen-row').hidden = swap || screens.length < 2;
  $('ask-screen-hint').hidden = !linux;
  $('message').textContent = '';
  show('ask');
});

on('control', ({ on: enabled, error }) => {
  $('control').checked = enabled;
  $('control-error').textContent = error || '';
  if (channel?.readyState === 'open') channel.send(enabled ? 'control' : 'view');
});

on('ended', (text) => {
  cleanUp();
  document.body.classList.remove('full');
  $('message').textContent = text;
  $('control-error').textContent = '';
  show('home');
});

function setOnline(yes) {
  $('online').textContent = yes ? 'Online. Your code works while SwapSeat is open.' : 'Offline. Trying to reconnect…';
}

$('copy').onclick = async () => {
  await call('copy-code');
  $('copy').textContent = 'Copied';
  setTimeout(() => { $('copy').textContent = 'Copy code'; }, 1500);
};
$('renew').onclick = () => call('new-code');
$('visit').onsubmit = async (e) => {
  e.preventDefault();
  $('message').textContent = await call('visit', $('their-code').value) || '';
};
$('swap').onclick = async () => {
  $('message').textContent = await call('visit', $('their-code').value, true) || '';
};
$('cancel').onclick = () => call('end');
$('allow-swap').onclick = () => share(true);
$('allow-control').onclick = () => share(true);
$('allow-view').onclick = () => share(false);
$('deny').onclick = () => call('deny');
$('control').onchange = (e) => call('control', e.target.checked);
$('stop').onclick = () => call('end');
$('leave').onclick = () => call('end');
$('full').onclick = () => call('fullscreen');

call('init').then(({ code, online }) => {
  $('code').textContent = code;
  if (online) setOnline(true);
});
