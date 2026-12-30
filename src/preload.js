const { contextBridge, ipcRenderer } = require('electron');

const CALLS = ['init', 'new-code', 'copy-code', 'visit', 'end', 'dropped', 'deny', 'allow', 'failed', 'offer', 'answer', 'live', 'control', 'using', 'fullscreen'];
const EVENTS = ['code', 'online', 'ask', 'visiting', 'offer', 'answer', 'control', 'grabbed', 'ended', 'fullscreen'];

contextBridge.exposeInMainWorld('swapseat', {
  call: (name, ...args) => {
    if (!CALLS.includes(name)) throw new Error(`unknown call ${name}`);
    return ipcRenderer.invoke(name, ...args);
  },
  on: (name, fn) => {
    if (EVENTS.includes(name)) ipcRenderer.on(name, (_e, data) => fn(data));
  },
  input: (msg) => ipcRenderer.send('input', msg),
});
