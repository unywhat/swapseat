// Runs the small native helper that moves the mouse and presses keys.
const { spawn, execFile } = require('node:child_process');
const path = require('node:path');
const { app } = require('electron');

const exe = process.platform === 'win32' ? 'swapseat-input.exe' : 'swapseat-input';
const helper = app.isPackaged
  ? path.join(process.resourcesPath, exe)
  : path.join(__dirname, '..', 'native', 'target', 'release', exe);

/** Linux: the monitors, as [{ name, width, height }]. */
function listOutputs() {
  return new Promise((resolve) => {
    execFile(helper, ['--list'], { timeout: 5000 }, (err, out) => {
      if (err) return resolve([]);
      resolve(out.trim().split('\n').filter(Boolean).map((line) => {
        const [name, width, height] = line.split('\t');
        return { name, width: +width, height: +height };
      }));
    });
  });
}

/** Linux: makes a motionless screen send its first picture. */
function poke(output) {
  execFile(helper, ['--poke', output], { timeout: 5000 }, () => {});
}

const int = (n) => (Number.isFinite(n) ? Math.round(n) : null);

/** Turns one message from the other person into a helper line, or null. */
function toLine(msg) {
  if (!Array.isArray(msg)) return null;
  const [kind, a, b] = msg;
  const x = int(a);
  const y = int(b);
  if (kind === 'r') return 'r';
  if (x === null || y === null || !['m', 'b', 'w', 'k'].includes(kind)) return null;
  return `${kind} ${x} ${y}`;
}

class Input {
  constructor(args, onError) {
    this.error = '';
    this.proc = spawn(helper, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc.stdin.on('error', () => {});
    this.proc.stdout.resume();
    this.proc.stderr.on('data', (d) => { this.error = d.toString().trim(); });
    this.proc.on('error', (e) => this.fail(onError, e.message));
    this.proc.on('exit', (code) => { if (code) this.fail(onError, this.error); });
  }

  fail(onError, text) {
    if (this.stopped) return;
    this.stopped = true;
    onError(text || 'The input helper stopped');
  }

  send(msg) {
    const line = toLine(msg);
    if (line && !this.stopped) this.proc.stdin.write(`${line}\n`);
  }

  stop() {
    this.stopped = true;
    this.proc.stdin.end(); // the helper releases held keys, then exits
  }
}

/** Whether this computer's own keyboard and mouse can be taken over; null or the reason. */
function grabProblem() {
  return new Promise((resolve) => {
    execFile(helper, ['--can-grab'], { timeout: 5000 }, (err, _out, text) => {
      resolve(err ? text.trim() || err.message : null);
    });
  });
}

/**
 * Takes this computer's own keyboard, and with 'all' its mouse too, away from the
 * system and reports what is done with them. Ctrl+Alt+Shift+Esc gives them back.
 */
class Grab {
  constructor(mode, { onInput, onEscape, onError }) {
    this.error = '';
    this.proc = spawn(helper, ['--grab', mode], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc.stdin.on('error', () => {});
    let rest = '';
    this.proc.stdout.on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        if (this.stopped) return;
        const [kind, a, b] = line.trim().split(' ');
        if (kind === 'escape') { this.stop(); onEscape(); } else if (kind !== 'ready') onInput([kind, Number(a), Number(b)]);
      }
    });
    this.proc.stderr.on('data', (d) => { this.error = d.toString().trim(); });
    const fail = (text) => {
      if (this.stopped) return;
      this.stopped = true;
      onError(text || 'The keyboard and mouse could not be taken over');
    };
    this.proc.on('error', (e) => fail(e.message));
    this.proc.on('exit', () => fail(this.error));
  }

  stop() {
    this.stopped = true;
    this.proc.stdin.end();
  }
}

module.exports = { Input, Grab, grabProblem, listOutputs, poke, toLine };
