// A full-screen window that records the input it gets, for e2e.js.
const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => {
  const win = new BrowserWindow({ fullscreen: true, frame: false });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadURL(`data:text/html,${encodeURIComponent(`<!DOCTYPE html><title>target</title>
    <body style="margin:0;background:rgb(20,120,60)"><script>
    window.log = [];
    const put = (e, ...x) => { log.push([e.type, ...x]); e.preventDefault(); };
    onmousedown = onmouseup = (e) => put(e, e.button, e.clientX / innerWidth, e.clientY / innerHeight);
    onwheel = (e) => log.push(['wheel', Math.sign(e.deltaY)]);
    onkeydown = onkeyup = (e) => put(e, e.code, e.key);
    oncontextmenu = (e) => e.preventDefault();
    </script>`)}`);
});
