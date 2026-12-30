// Runs two copies of the app against each other through the real meeting servers,
// using only what a person would click. It moves the real mouse and types, so run
// it in a virtual machine or a nested desktop, not on a desktop you are using.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright-core');

const root = path.join(__dirname, '..');
const out = path.join(__dirname, 'out');
const args = process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=wayland'] : [];
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const apps = [];

async function launch(entry, packaged) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'swapseat-'));
  const options = packaged
    ? { executablePath: packaged, args: [...args, `--user-data-dir=${data}`] }
    : { args: [...args, `--user-data-dir=${data}`, path.join(root, entry)] };
  const app = await _electron.launch(options);
  apps.push(app);
  app.process().stderr.on('data', (d) => fs.appendFileSync(path.join(out, 'log.txt'), d));
  return app.firstWindow();
}

async function until(what, fn, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error(`timed out: ${what} (last: ${last})`);
}

const visible = (page, id) => until(`#${id} to show`, () => page.locator(`#${id}`).isVisible());

// The full-screen target covers the app windows, and covered windows may not draw.
// So buttons are pressed in the page, and photos are only taken when possible.
const press = (page, selector) => page.evaluate((q) => document.querySelector(q).click(), selector);
const photo = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`), timeout: 3000 })
  .catch(() => console.log(`   (no photo of ${name})`));

/** One pixel of the received video, away from the middle where the pointer rests. */
const pixel = (page) => page.evaluate(() => {
  const v = document.getElementById('video');
  if (!v.videoWidth) return null;
  const c = new OffscreenCanvas(1, 1).getContext('2d');
  c.drawImage(v, v.videoWidth * 0.4, v.videoHeight * 0.6, 1, 1, 0, 0, 1, 1);
  return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
});
const near = (a, b, d) => a.every((n, i) => Math.abs(n - b[i]) <= d);

async function main() {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const exe = process.env.SWAPSEAT_EXE;
  const host = await launch('.', exe);
  const viewer = await launch('.', exe);
  const target = await launch('test/target.js');
  const log = () => target.evaluate(() => window.log);
  const clear = () => target.evaluate(() => { window.log.length = 0; });

  for (const p of [host, viewer]) await until('online', async () => /^Online/.test(await p.textContent('#online')));
  const code = await host.textContent('#code');
  await photo(host, 'home');
  const knock = async () => {
    await viewer.fill('#their-code', code.toLowerCase());
    await press(viewer, '#visit button');
    await visible(host, 'ask');
  };

  console.log('1. wrong and own codes are refused');
  await viewer.fill('#their-code', 'nope');
  await press(viewer, '#visit button');
  await until('a message', async () => /not complete/.test(await viewer.textContent('#message')));

  console.log('2. saying no');
  await knock();
  await photo(host, 'ask');
  await press(host, '#deny');
  await until('refusal', async () => (await viewer.textContent('#message')) === 'They said no.');

  console.log('3. only see');
  await knock();
  await press(host, '#allow-view');
  await visible(viewer, 'viewing');
  await visible(host, 'hosting');
  await photo(host, 'hosting');
  // On Windows the app keeps itself on top; put the target back over it.
  await apps[2].evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].moveTop());
  let rgb;
  await until('the shared picture', async () => {
    const c = rgb = await pixel(viewer);
    return c && near(c, [20, 120, 60], 25);
  }).catch(async (e) => { await photo(viewer, 'viewing'); throw new Error(`${e.message}, pixel ${rgb}`); });
  console.log('   picture arrives, pixel', rgb);
  await clear();
  const at = async (fx, fy) => {
    const box = await viewer.locator('#video').boundingBox();
    const [w, h] = await viewer.evaluate(() => { const v = document.getElementById('video'); return [v.videoWidth, v.videoHeight]; });
    const s = Math.min(box.width / w, box.height / h);
    return [box.x + box.width / 2 + (fx - 0.5) * w * s, box.y + box.height / 2 + (fy - 0.5) * h * s];
  };
  await viewer.mouse.click(...await at(0.5, 0.5));
  await viewer.keyboard.press('a');
  await sleep(1000);
  assert.deepStrictEqual(await log(), [], 'input must be ignored in view-only mode');

  console.log('4. control');
  await press(host, '#control');
  await until('control', async () => /can use/.test(await viewer.textContent('#viewing-text')));
  await sleep(500);
  for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.75], [0.9, 0.2]]) {
    await clear();
    await viewer.mouse.click(...await at(fx, fy));
    const hit = await until('a click', async () => (await log()).find((e) => e[0] === 'mousedown'));
    console.log('   clicked', [fx, fy], 'landed', hit.slice(2, 4).map((n) => +n.toFixed(3)));
    assert.ok(near([fx, fy], hit.slice(2), 0.01), `landed at ${hit}`);
  }
  await clear();
  await viewer.mouse.wheel(0, 100);
  await until('scrolling down', async () => (await log()).some((e) => e[0] === 'wheel' && e[1] === 1));
  await clear();
  await viewer.keyboard.press('Shift+KeyH');
  await viewer.keyboard.press('KeyI');
  await viewer.keyboard.press('ArrowLeft');
  await until('keys', async () => (await log()).some((e) => e[0] === 'keyup' && e[1] === 'ArrowLeft'));
  const typed = (await log()).filter((e) => e[0] === 'keydown').map((e) => e[2]);
  console.log('   typed', typed);
  assert.deepStrictEqual(typed, ['Shift', 'H', 'i', 'ArrowLeft']);
  await photo(viewer, 'viewing');

  console.log('5. leaving with a key held lets go of it');
  await clear();
  await viewer.keyboard.down('KeyB');
  await until('key down', async () => (await log()).some((e) => e[0] === 'keydown'));
  await press(viewer, '#leave');
  await until('key up', async () => (await log()).some((e) => e[0] === 'keyup' && e[1] === 'KeyB'));
  await viewer.keyboard.up('KeyB');
  await visible(host, 'home');
  await visible(viewer, 'home');

  console.log('6. control from the start, then the host stops');
  await knock();
  await press(host, '#allow-control');
  await visible(viewer, 'viewing');
  await until('control', async () => /can use/.test(await viewer.textContent('#viewing-text')));
  await press(host, '#stop');
  await until('stop', async () => (await viewer.textContent('#message')) === 'They stopped sharing.');

  console.log('7. a renewed code replaces the old one');
  await press(host, '#renew');
  await until('new code', async () => (await host.textContent('#code')) !== code);
  await viewer.fill('#their-code', code);
  await press(viewer, '#visit button');
  await until('no answer', async () => /Nobody answered/.test(await viewer.textContent('#message')), 30);
  assert.ok(await host.locator('#home').isVisible());
  console.log('all passed');
}

main().catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => {
    await Promise.all(apps.map((a) => Promise.race([a.close().catch(() => {}), sleep(5000)])));
    process.exit();
  });
