'use strict';
// Several windows in one process: a real second launch must open a window in the first
// process, each window must keep its own script menu entries, and closing one must not
// disturb the others. The site is a local stub; nothing leaves the machine.
const { app, BrowserWindow, Menu, session } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.join(__dirname, '../..');
const profileArg = process.argv.find((arg) => arg.startsWith('--test-profile='));
const profile = profileArg
  ? profileArg.slice('--test-profile='.length)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'douyin-multi-'));
app.setPath('userData', profile);
app.disableHardwareAcceleration();
app.on('browser-window-created', (_, win) => win.hide());
const timeout = setTimeout(() => { console.error('timed out'); app.exit(2); }, 40000);

async function until(what, probe) {
  for (let i = 0; i < 100; i += 1) {
    if (await probe()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for: ${what}`);
}

app.whenReady().then(async () => {
  if (profileArg) {
    // The second launch: the real startup path must give up and exit by itself.
    await require(path.join(root, 'app/main/lifecycle')).start();
    return;
  }
  session.defaultSession.protocol.handle('https', () => new Response(
    '<!doctype html><html><head><title>stub</title><script></script></head><body><p>stub</p></body></html>',
    { headers: { 'content-type': 'text/html' } },
  ));

  await require(path.join(root, 'app/main/lifecycle')).start();
  const { getMainWindow, getMainWindows } = require(path.join(root, 'app/main/window'));
  const { listCommands } = require(path.join(root, 'app/main/userscript-menu'));
  const commandsOf = (win) => listCommands(win.webContents);
  const item = (menu, label) => Menu.getApplicationMenu().items
    .find((entry) => entry.label === menu).submenu.items.find((entry) => entry.label === label);
  // Panels the script opened, i.e. where a menu click ended up.
  const panels = (win) => win.webContents.executeJavaScript('document.querySelectorAll("[class*=pops]").length');

  const first = getMainWindow();
  await until('first window commands', () => commandsOf(first).length > 0);

  const child = spawn(process.execPath, [__filename, `--test-profile=${profile}`], { stdio: 'inherit' });
  const exitCode = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(exitCode, 0, 'the second launch exits by itself');
  await until('a window for the second launch', () => getMainWindows().length === 2);
  const second = getMainWindow();
  assert.notEqual(second, first);
  assert.equal(second.webContents.session, first.webContents.session, 'same login');
  assert.notDeepEqual(second.getPosition(), first.getPosition(), 'not exactly on top');
  await until('second window commands', () => commandsOf(second).length > 0);
  assert.ok(commandsOf(first).length > 0, 'the first window kept its commands');

  // The menu acts on the window the user is in. Focus is emulated, so the test does not
  // depend on being allowed to take the foreground.
  first.emit('focus');
  assert.equal(getMainWindow(), first);
  await until('settings entry', () => item('抖音优化', '打开配置界面').enabled);
  const before = [await panels(first), await panels(second)];
  item('抖音优化', '打开配置界面').click();
  await until('settings panel in the first window', async () => (await panels(first)) > before[0]);
  assert.equal(await panels(second), before[1], 'and not in the second');

  item('导航', '新窗口').click();
  await until('a third window', () => getMainWindows().length === 3);
  const third = getMainWindow();
  third.close(); // while it is still loading
  await until('the third window to go', () => getMainWindows().length === 2);
  // Which one is next is up to Windows (it focuses one), so only check that it is a live one.
  assert.ok([first, second].includes(getMainWindow()));

  first.emit('focus');
  first.close();
  await until('the first window to go', () => getMainWindows().length === 1);
  assert.equal(getMainWindow(), second);
  assert.equal(second.isDestroyed(), false);
  await until('menu for the second window', () => item('抖音优化', '打开配置界面').enabled);

  // An app-wide switch reloads what is open.
  const reloaded = new Promise((resolve) => second.webContents.once('did-finish-load', resolve));
  item('体验增强', '启用网页抖音体验增强（6.3）').click();
  await reloaded;

  clearTimeout(timeout);
  console.log('MULTI_WINDOW=passed: second launch, per-window menu, close while loading, app-wide reload');
  second.destroy();
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
