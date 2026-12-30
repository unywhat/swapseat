// Shared by the end-to-end tests.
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

function start(main) {
  main().then(() => console.log('all passed'), (e) => { console.error(e); process.exitCode = 1; })
    .finally(async () => {
      await Promise.all(apps.map((a) => Promise.race([a.close().catch(() => {}), sleep(5000)])));
      process.exit();
    });
}

module.exports = { apps, launch, near, out, photo, pixel, press, root, sleep, start, until, visible };
