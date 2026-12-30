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

module.exports = { Input, listOutputs, poke, toLine };
