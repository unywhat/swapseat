// TrueSwap and key capture. One computer cannot really swap with itself, so copy A
// does everything for real while copy B only plays the friend: B leaves the desktop
// alone and writes down the input it receives. Like e2e.js, never run this on a
// desktop you are using.
const assert = require('node:assert');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { apps, launch, near, out, photo, pixel, press, root, sleep, start, until, visible } = require('./lib');

const WIN = process.platform === 'win32';

// Runs inside an app. Replaces its hands, and for the friend also its effect here.
const stub = (app, friend, fakeHands) => app.evaluate(({ app: a }, [isFriend, fake]) => {
  const load = process.getBuiltinModule('node:module').createRequire(`${a.getAppPath()}/src/main.js`);
  const input = load('./input');
  if (fake) {
    input.grabProblem = async () => null;
    input.Grab = class { constructor(mode, on) { global.hands = on; global.mode = mode; } stop() {} };
  }
  if (!isFriend) return;
  global.got = [];
  input.Input = class { send(m) { global.got.push(m); } stop() { global.got.push(['stopped']); } };
  load('./swap').create = () => ({
    prepare: async () => ({ id: String(global.screenId || ''), args: [] }), enter: async () => {}, leave: async () => {},
  });
  global.screenId = process.platform === 'win32' ? load('electron').screen.getPrimaryDisplay().id : '';
}, [friend, fakeHands]);

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const exe = process.env.SWAPSEAT_EXE;
  process.env.SWAPSEAT_TEST_GRAB = '1';
  const a = await launch('.', exe);
  const b = await launch('.', exe);
  const target = await launch('test/target.js');
  const [appA, appB, appT] = apps;
  await stub(appA, false, !WIN);
  await stub(appB, true, true);
  const log = () => target.evaluate(() => window.log);
  const clear = () => target.evaluate(() => { window.log.length = 0; });
  const got = () => appB.evaluate(() => global.got);
  const friendDoes = (...m) => appB.evaluate((_e, x) => global.hands.onInput(x), m);

  // A's own keyboard and mouse: marked input on Windows, a direct call elsewhere.
  let hands;
  const helper = exe && WIN ? path.join(path.dirname(exe), 'resources', 'swapseat-input.exe')
    : path.join(root, 'native', 'target', 'release', 'swapseat-input.exe');
  if (WIN) {
    hands = spawn(helper, ['--rect', '0', '0', '1024', '768'], { env: { ...process.env, SWAPSEAT_TEST_HANDS: '1' } });
  }
  const ownerDoes = (...m) => (WIN ? hands.stdin.write(`${m.join(' ')}\n`)
    : appA.evaluate((_e, x) => (x[0] === 'escape' ? global.hands.onEscape() : global.hands.onInput(x)), m));
  const has = (list, m) => list.some((x) => JSON.stringify(x.slice(0, m.length)) === JSON.stringify(m));
  for (const p of [a, b]) await until('online', async () => /^Online/.test(await p.textContent('#online')));

  if (WIN) {
    console.log('1. the Windows key goes to the friend');
    await a.fill('#their-code', await b.textContent('#code'));
    await press(a, '#visit button');
    await visible(b, 'ask');
    await press(b, '#allow-control');
    await until('control', async () => /can use/.test(await a.textContent('#viewing-text')));
    await until('focus', () => appA.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      w.focus();
      return w.isFocused();
    }));
    await sleep(1000);
    ownerDoes('k', 125, 1); ownerDoes('k', 125, 0);
    ownerDoes('k', 56, 1); ownerDoes('k', 15, 1); ownerDoes('k', 15, 0); ownerDoes('k', 56, 0);
    await until('Win and Alt+Tab', async () => {
      const g = await got();
      return has(g, ['k', 125, 1]) && has(g, ['k', 125, 0]) && has(g, ['k', 15, 1]) && has(g, ['k', 56, 0]);
    });
    assert.ok(await appA.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused()), 'nothing opened here');
    await press(a, '#leave');
    await visible(b, 'home');
    await visible(a, 'home');
  }

  console.log('2. swapping');
  const before = WIN ? '' : execFileSync('hyprctl', ['-j', 'monitors']).toString();
  await b.fill('#their-code', await a.textContent('#code'));
  await press(b, '#swap');
  await visible(a, 'ask');
  await photo(a, 'ask-swap');
  assert.strictEqual(await a.textContent('#ask-problem'), '');
  await press(a, '#allow-swap');
  await visible(a, 'viewing');
  await visible(b, 'viewing');
  await sleep(1500);
  if (process.env.SHOTS) execFileSync('sh', ['-c', process.env.SHOTS]);
  if (WIN) await appA.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].moveTop());
  let rgb;
  await until('the desktop under the swap', async () => {
    rgb = await pixel(b);
    return rgb && near(rgb, [20, 120, 60], 25);
  }).catch(async (e) => { await photo(b, 'swap-b'); await photo(a, 'swap-a'); throw new Error(`${e.message} ${rgb}`); });
  console.log('   friend sees this desktop, not the swap window', rgb);

  console.log('3. the friend uses this computer');
  await sleep(500);
  await clear();
  const [w, h] = await b.evaluate(() => [document.getElementById('video').videoWidth, document.getElementById('video').videoHeight]);
  await friendDoes('d', -0.2 * w, 0.1 * h);
  await friendDoes('b', 0, 1);
  await friendDoes('b', 0, 0);
  await friendDoes('k', 35, 1);
  await friendDoes('k', 35, 0);
  const hit = await until('the click', async () => (await log()).find((e) => e[0] === 'mousedown'));
  console.log('   clicked [0.3, 0.6] landed', hit.slice(2).map((n) => +n.toFixed(3)));
  assert.ok(near([0.3, 0.6], hit.slice(2), 0.01));
  await until('the key', async () => (await log()).some((e) => e[0] === 'keydown' && e[1] === 'KeyH'));

  console.log('4. this keyboard and mouse go to the friend only');
  await clear();
  await appB.evaluate(() => { global.got.length = 0; });
  ownerDoes('k', 36, 1); ownerDoes('k', 36, 0);
  ownerDoes('k', 125, 1); ownerDoes('k', 125, 0);
  ownerDoes('b', 2, 1); ownerDoes('b', 2, 0);
  ownerDoes('w', 0, 120);
  if (WIN) ownerDoes('m', 9000, 9000); else ownerDoes('d', -50, -50);
  await until('all of it', async () => {
    const g = await got();
    return has(g, ['k', 36, 1]) && has(g, ['k', 125, 0]) && has(g, ['b', 2, 1]) && has(g, ['w', 0, 120]) && has(g, ['m']);
  }).catch(async (e) => { throw new Error(`${e.message}; got ${JSON.stringify(await got())}`); });
  await sleep(500);
  assert.deepStrictEqual(await log(), [], 'nothing may reach this computer');

  console.log('5. Ctrl+Alt+Shift+Esc swaps back');
  if (WIN) for (const k of [29, 56, 42, 1]) ownerDoes('k', k, 1); else ownerDoes('escape');
  await until('home', async () => await a.locator('#home').isVisible() && await b.locator('#home').isVisible());
  assert.ok(has(await got(), ['stopped']), 'the friend lets go of everything');
  if (WIN) {
    for (const k of [1, 42, 56, 29]) ownerDoes('k', k, 0);
    hands.stdin.end();
    await until('a normal window', () => appA.evaluate(({ BrowserWindow }) => {
      const x = BrowserWindow.getAllWindows()[0];
      return !x.isAlwaysOnTop() && !x.isFullScreen() && x.isFocusable();
    }));
  } else {
    const names = (json) => JSON.parse(json).map((m) => `${m.name}:${m.activeWorkspace.name}`).join();
    await until('monitors as before', () => names(execFileSync('hyprctl', ['-j', 'monitors']).toString()) === names(before));
    const ws = JSON.parse(execFileSync('hyprctl', ['-j', 'workspaces']).toString()).map((x) => x.name);
    assert.ok(!ws.includes('swapseat'), `left behind: ${ws}`);
  }
  await clear();
  assert.ok(await appT.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()));
}

start(main);
