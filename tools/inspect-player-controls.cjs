'use strict';
const { app, BrowserWindow, session, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const root = path.join(__dirname, '..');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'douyin-control-inspect-')));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('in-process-gpu');
app.userAgentFallback = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/' + process.versions.chrome.split('.')[0] + '.0.0.0 Safari/537.36';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const state = { loaded: false, errors: [] };
app.whenReady().then(async () => {
  console.log('INSPECT_READY');
  const harness = require('./e2e/harness');
  const received = harness.installPreloadIpc({ experienceEnhancerEnabled: true });
  const win = new BrowserWindow({ show: true, width: 1280, height: 800, webPreferences: { preload: path.join(root, 'app/preload/index.js'), contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });
  win.webContents.on('console-message', e => { if (e.level >= 2) state.errors.push(e.message); });
  const room = process.argv.find(x => x.startsWith('--room='))?.slice(7) || '271499711435';
  console.log('INSPECT_LOADING');
  try { await Promise.race([win.loadURL('https://live.douyin.com/' + room), delay(30000).then(() => { throw new Error('load timeout'); })]); } catch (error) { state.loadError = error.message; }
  console.log('INSPECT_LOADED', JSON.stringify(state));
  await delay(12000);
  const info = await win.webContents.executeJavaScript(`(() => {
    const root = document.querySelector('.douyin-player, .xgplayer') || document;
    const all = [...root.querySelectorAll('*')];
    const candidates = all.filter(el => /倍速|playback|setting-playback|playbackRatio/i.test((el.className && typeof el.className === 'string' ? el.className : '') + ' ' + (el.textContent || '')));
    const describe = el => { const r=el.getBoundingClientRect(), c=getComputedStyle(el); return {tag:el.tagName, cls:typeof el.className==='string'?el.className:'', text:(el.textContent||'').trim().slice(0,180), x:Math.round(r.x), y:Math.round(r.y), w:Math.round(r.width), h:Math.round(r.height), display:c.display, position:c.position, overflow:c.overflow, opacity:c.opacity, pointerEvents:c.pointerEvents, z:c.zIndex, rect:{top:r.top,right:r.right,bottom:r.bottom,left:r.left}}; };
    const trigger = all.find(el => /倍速/.test(el.textContent||'') && (el.matches('button,[role=button],xg-icon,dy-icon') || /setting/.test(typeof el.className==='string'?el.className:''))) || all.find(el => /playbackRatio|playback-setting/.test(typeof el.className==='string'?el.className:''));
    return {href:location.href, title:document.title, ready:document.readyState, state:window.__douyinDesktopStartLiveAudience ? 'bridge' : null, candidates:candidates.slice(0,80).map(describe), trigger:trigger?describe(trigger):null, text:document.body.innerText.slice(-1200), scriptLoaded:typeof window.__douyinDesktopStartLiveAudience === 'function'};
  })()`);
  fs.writeFileSync(path.join(__dirname, '../../../inspect-player-controls.json'), JSON.stringify({state, info}, null, 2));
  console.log(JSON.stringify({state, info, userscriptLoadStates: received.received.userscriptLoadStates}, null, 2));
  win.destroy(); app.quit();
}).catch(error => { console.error(error); app.exit(1); });
setTimeout(() => app.exit(2), 40000).unref();
