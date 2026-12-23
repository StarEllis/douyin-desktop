'use strict';
// Watch statistics against real windows: what counts is whether any part of the window can be
// seen, not whether it has focus. Runs the app's real startup on a local stub site, in small
// windows in the corner of the screen that never take the focus.
const { app, BrowserWindow, screen, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '../..');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'douyin-on-screen-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ scriptEnabled: false, experienceEnhancerEnabled: true }));
app.setPath('userData', profile);
const timeout = setTimeout(() => { console.error('timed out'); app.exit(2); }, 55000);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SIZE = { width: 360, height: 240 };

function place(win, dx = 0) {
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  win.setMinimumSize(1, 1);
  win.setBounds({ x: x + width - SIZE.width - 20 - dx, y: y + height - SIZE.height - 20, ...SIZE });
}
app.on('browser-window-created', (_event, win) => {
  win.setFocusable(false);
  win.setAlwaysOnTop(true);
  place(win);
});

const PAGE = `<!doctype html><html><head><title>stub</title><script></script></head>
<body style="margin:0"><div data-e2e="feed-active-video" data-e2e-vid="v1" style="width:340px;height:180px"><video style="width:340px;height:180px"></video></div>
<script>const v = document.querySelector('video');
Object.defineProperty(v, 'readyState', { value: 4 }); Object.defineProperty(v, 'paused', { get: () => !!window.stopped });</script></body></html>`;

app.whenReady().then(async () => {
  session.defaultSession.protocol.handle('https', () => new Response(PAGE, { headers: { 'content-type': 'text/html' } }));
  await require(path.join(root, 'app/main/lifecycle')).start();
  const win = require(path.join(root, 'app/main/window')).getMainWindow();
  const js = (code, target = win) => target.webContents.executeJavaScript(code);
  const onScreen = () => js('window.__douyinDesktopOnScreen');
  const videoSeconds = () => js(`(async () => {
    const db = await new Promise((resolve) => { const r = indexedDB.open('douyin-enhancer-stats'); r.onsuccess = () => resolve(r.result); });
    const all = await new Promise((resolve) => { const r = db.transaction('dailyStats').objectStore('dailyStats').getAll(); r.onsuccess = () => resolve(r.result); });
    db.close(); return all.reduce((sum, day) => sum + day.watchTimeSec, 0);
  })()`);
  const liveMs = () => Object.values(JSON.parse(fs.readFileSync(path.join(profile, 'live-watch.json'), 'utf8'))).reduce((a, b) => a + b, 0);

  await delay(4500);
  assert.equal(await onScreen(), true);
  assert.equal(await js('document.hasFocus()'), false, 'the user is working in another program');
  assert.ok(await videoSeconds() >= 2, 'a video beside other work counts');

  const cover = new BrowserWindow({ show: false, frame: false, skipTaskbar: true, backgroundColor: '#333333' });
  await cover.loadURL('data:text/html,cover');
  const edge = win.getBounds();
  cover.setBounds({ x: edge.x - 10, y: edge.y - 10, width: edge.width + 20, height: edge.height + 20 });
  cover.showInactive(); cover.moveTop();
  await delay(5000);
  assert.equal(await onScreen(), false, 'completely covered');
  assert.equal(await js('document.visibilityState'), 'visible', 'the page itself is not throttled');
  const covered = await videoSeconds();
  await delay(3500);
  assert.equal(await videoSeconds(), covered, 'a covered video does not count');

  cover.setBounds({ ...cover.getBounds(), x: edge.x + 180 });
  await delay(5500);
  assert.equal(await onScreen(), true, 'half covered can still be seen');
  assert.ok(await videoSeconds() > covered);
  cover.hide();

  // A live room, on its own origin.
  await win.loadURL('https://live.douyin.com/123');
  await delay(6500);
  const live = liveMs();
  assert.ok(live >= 4000 && live <= 7500, `live ${live} ms`);
  assert.equal(await js('Object.keys(window.__douyinDesktopLiveWatch()).length'), 1);

  win.minimize();
  await delay(3000);
  assert.equal(await onScreen(), false, 'minimized');
  const minimized = liveMs();
  await delay(6000);
  assert.ok(liveMs() - minimized <= 5000, 'at most the report already pending');

  clearTimeout(timeout);
  console.log('ON_SCREEN=passed: beside other work, covered, half covered, live room, minimized');
  app.exit(0);
}).catch((error) => { console.error(error); app.exit(1); });
