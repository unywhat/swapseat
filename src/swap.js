// TrueSwap: both computers are used from the other one at the same time.
//
// This screen shows only the friend's desktop, while the friend works on this
// computer's own desktop. The friend must not be sent the picture of their own
// desktop back, so the two are kept apart:
//   Hyprland  this computer's workspaces move to a virtual monitor, which is shared
//   Windows   the friend's desktop is a layer that clicks pass through and that
//             screen capture leaves out
const { execFile } = require('node:child_process');
const os = require('node:os');
const { screen } = require('electron');

const LINUX = process.platform === 'linux';
const OUTPUT = 'SWAPSEAT';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function hyprctl(...args) {
  return new Promise((resolve, reject) => {
    execFile('hyprctl', args, { timeout: 5000, maxBuffer: 8 << 20 }, (err, out) => {
      if (err) reject(new Error('Hyprland did not answer')); else resolve(out.trim());
    });
  });
}
const ask = async (what) => JSON.parse(await hyprctl('-j', what));

/** Tries the Lua form of a command, then the form older configurations use. */
async function run(lua, ...legacy) {
  if (await hyprctl(...lua) === 'ok') return;
  const answer = await hyprctl(...legacy);
  if (answer !== 'ok') throw new Error(`Hyprland refused: ${answer.slice(0, 120)}`);
}
const quote = (s) => JSON.stringify(String(s));
const target = (ws) => (ws.id > 0 ? String(ws.id) : `name:${ws.name}`);
const focusWorkspace = (ws) => run(['dispatch', `hl.dsp.focus({ workspace = ${quote(ws)} })`], 'dispatch', 'workspace', ws);
const moveWorkspace = (ws, monitor) => run(
  ['dispatch', `hl.dsp.workspace.move({ workspace = ${quote(ws)}, monitor = ${quote(monitor)} })`],
  'dispatch', 'moveworkspacetomonitor', ws, monitor,
);
const moveWindow = (address, ws) => run(
  ['dispatch', `hl.dsp.window.move({ workspace = ${quote(ws)}, window = ${quote(`address:${address}`)}, follow = false })`],
  'dispatch', 'movetoworkspacesilent', `${ws},address:${address}`,
);

/** Why this computer cannot swap, or null. */
async function problem() {
  if (LINUX) {
    if (!process.env.HYPRLAND_INSTANCE_SIGNATURE) return 'TrueSwap works on Hyprland and Windows only.';
    return null;
  }
  return Number(os.release().split('.')[2]) >= 19041 ? null : 'TrueSwap needs Windows 10 version 2004 or newer.';
}

/** Removes what a crash in the middle of a swap may have left behind. */
async function cleanUp() {
  if (!LINUX || !process.env.HYPRLAND_INSTANCE_SIGNATURE) return;
  const left = (await ask('monitors')).some((m) => m.name === OUTPUT);
  if (left) await hyprctl('output', 'remove', OUTPUT); // Hyprland moves its workspaces back
}

class Hyprland {
  constructor(win) { this.win = win; }

  async me() {
    const mine = (await ask('clients')).find((c) => c.pid === process.pid);
    if (!mine) throw new Error('Could not find the SwapSeat window');
    return mine;
  }

  /** Makes the virtual monitor. Returns the screen to share. */
  async prepare() {
    await cleanUp();
    const me = await this.me();
    this.monitor = (await ask('monitors')).find((m) => m.id === me.monitor);
    const { width, height, refreshRate, scale } = this.monitor;
    if (await hyprctl('output', 'create', 'headless', OUTPUT) !== 'ok') throw new Error('Hyprland could not make a virtual monitor');
    this.made = true;
    const mode = `${width}x${height}@${Math.round(refreshRate)}`;
    await run(
      ['eval', `hl.monitor({ output = "${OUTPUT}", mode = "${mode}", position = "auto", scale = ${scale} })`],
      'keyword', 'monitor', `${OUTPUT},${mode},auto,${scale}`,
    );
    await sleep(300);
    return { id: OUTPUT, args: ['--output', OUTPUT] };
  }

  async enter() {
    const me = await this.me();
    this.window = me.address;
    this.home = target(me.workspace);
    const active = (await ask('monitors')).find((m) => m.name === this.monitor.name).activeWorkspace;
    this.active = target(active);
    this.moved = (await ask('workspaces'))
      .filter((w) => w.monitor === this.monitor.name && !w.name.startsWith('special'))
      .map(target);
    await moveWindow(this.window, 'name:swapseat');
    await focusWorkspace('name:swapseat');
    await moveWorkspace('name:swapseat', this.monitor.name);
    // A workspace that held only this window is gone by now, so failures are fine.
    for (const ws of this.moved) await moveWorkspace(ws, OUTPUT).catch(() => {});
    this.win.setFullScreen(true);
    await focusWorkspace(this.active); // the friend's mouse and keys go here
  }

  async leave() {
    if (!this.made) return;
    this.made = false;
    this.win.setFullScreen(false);
    if (this.window) {
      const now = (await ask('workspaces')).filter((w) => w.monitor === OUTPUT && !w.name.startsWith('special')).map(target);
      for (const ws of now) await moveWorkspace(ws, this.monitor.name).catch(() => {});
      await moveWindow(this.window, this.home).catch(() => {});
    }
    await hyprctl('output', 'remove', OUTPUT);
    if (this.active) await focusWorkspace(this.active).catch(() => {});
  }
}

class Windows {
  constructor(win) { this.win = win; }

  async prepare() {
    const display = screen.getDisplayMatching(this.win.getBounds());
    const r = screen.dipToScreenRect(null, display.bounds);
    return { id: String(display.id), args: ['--rect', r.x, r.y, r.width, r.height].map(String) };
  }

  async enter() {
    this.entered = true;
    this.win.setContentProtection(true); // leave this window out of the shared picture
    this.win.setFullScreen(true);
    this.win.setAlwaysOnTop(true, 'screen-saver');
    this.win.setIgnoreMouseEvents(true); // the friend's clicks go to what is underneath
    this.win.setFocusable(false);
    this.win.blur();
  }

  async leave() {
    if (!this.entered) return;
    this.entered = false;
    this.win.setFocusable(true);
    this.win.setIgnoreMouseEvents(false);
    this.win.setAlwaysOnTop(false);
    this.win.setFullScreen(false);
    this.win.setContentProtection(false);
    this.win.focus();
  }
}

module.exports = { problem, cleanUp, create: (win) => (LINUX ? new Hyprland(win) : new Windows(win)) };
