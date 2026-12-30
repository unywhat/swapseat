const $ = (id) => document.getElementById(id);
const { call, on, input } = window.swapseat;

const ICE = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const VIEWS = ['home', 'waiting', 'ask', 'hosting', 'viewing'];
let pc = null; // the direct connection to the other computer
let channel = null;
let stream = null;
let friend = '';
let canControl = false;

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
  canControl = false;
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

async function share(control) {
  $('hosting-text').textContent = 'Starting…';
  if (!await call('allow', { screenId: $('ask-screen').value, control })) return;
  wait('Choose the screen to share…');
  let conn;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false });
    wait('Connecting…');
    const [track] = stream.getVideoTracks();
    track.contentHint = 'detail';
    track.onended = () => call('end');
    conn = connect();
    const sender = conn.addTrack(track, stream);
    const params = sender.getParameters();
    params.degradationPreference = 'balanced';
    for (const e of params.encodings) Object.assign(e, { maxBitrate: 15_000_000, maxFramerate: 60 });
    await sender.setParameters(params);

    channel = conn.createDataChannel('input');
    channel.onopen = () => {
      call('live');
      $('hosting-text').textContent = `${friend} can see this computer`;
      show('hosting');
    };
    channel.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data.length > 200) return;
      try { input(JSON.parse(e.data)); } catch { /* not input */ }
    };
    channel.onclose = () => call('dropped');

    await conn.setLocalDescription();
    await gathered(conn);
    if (pc === conn) await call('offer', conn.localDescription.sdp);
  } catch (err) {
    if (conn && pc !== conn) return; // already ended
    call('failed', err.name === 'NotAllowedError' || err.name === 'AbortError'
      ? 'No screen was chosen, so nothing was shared.' : `Could not share the screen: ${err.message}`);
  }
}

on('answer', (sdp) => pc?.setRemoteDescription({ type: 'answer', sdp }).catch((e) => call('failed', e.message)));

on('offer', async (sdp) => {
  wait('Connecting…');
  const conn = connect();
  conn.ontrack = (e) => {
    e.receiver.jitterBufferTarget = 0;
    $('video').srcObject = new MediaStream([e.track]);
  };
  conn.ondatachannel = (e) => {
    channel = e.channel;
    channel.onopen = () => {
      call('live');
      setCanControl(false);
      show('viewing');
      $('video').focus();
    };
    channel.onmessage = (m) => setCanControl(m.data === 'control');
    channel.onclose = () => call('dropped');
  };
  try {
    await conn.setRemoteDescription({ type: 'offer', sdp });
    await conn.setLocalDescription();
    await gathered(conn);
    if (pc === conn) await call('answer', conn.localDescription.sdp);
  } catch (err) {
    if (pc === conn) call('failed', err.message);
  }
});

// ---- using the other computer --------------------------------------------

function setCanControl(yes) {
  canControl = yes;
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
  if (!p || e.button > 4) return;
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

function onKey(e, down) {
  if ($('viewing').hidden) return;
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
window.addEventListener('blur', () => { held.clear(); send('r'); });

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

on('ask', ({ name, screens, linux }) => {
  friend = name;
  $('ask-name').textContent = name;
  $('ask-screen').replaceChildren(...screens.map((s) => new Option(s.label, s.id)));
  $('ask-screen-row').hidden = screens.length < 2;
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
$('cancel').onclick = () => call('end');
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
