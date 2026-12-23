'use strict';
// The watch statistics of 体验增强: what counts, what does not, and what must survive.
// The enhancer runs on local stub pages in hidden windows; nothing leaves the machine.
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { applyLadderStep } = require('../../app/recovery/blank-page');

const ENHANCER = fs.readFileSync(path.join(__dirname, '../../assets/douyin-experience-enhancer.user.js'), 'utf8');
const ORIGIN = 'https://www.douyin.com';
/** The enhancer looks at the page every 300 ms and saves within 2 s. */
const SEEN_MS = 700;
const SAVED_MS = 2400;

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'douyin-stats-')));
app.disableHardwareAcceleration();
const timeout = setTimeout(() => { console.error('timed out'); app.exit(2); }, 50000);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (win, fn, ...args) => win.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);

/** One case per session, so they can run at the same time without sharing data. */
function newSession(name) {
  const ses = session.fromPartition(`persist:${name}`);
  ses.protocol.handle('https', () => new Response('<!doctype html><body></body>', { headers: { 'content-type': 'text/html' } }));
  return ses;
}

async function openPage(ses, { enhancer = true } = {}) {
  const win = new BrowserWindow({ show: false, webPreferences: {
    session: ses, contextIsolation: false, nodeIntegration: false, sandbox: false, backgroundThrottling: false,
  } });
  await win.loadURL(`${ORIGIN}/`);
  // These windows never have focus, which must not matter: a video beside other work counts.
  await run(win, () => {
    window.unsafeWindow = window;
    window.__douyinDesktopLiveWatch = () => ({ '2026-01-05': 3600000 });
  });
  if (enhancer) await win.webContents.executeJavaScript(`${ENHANCER}\n;0`);
  await delay(400);
  return win;
}

const setCovered = (win, covered) => run(win, (value) => { window.__douyinDesktopOnScreen = !value; }, covered);
const show = (win, id) => run(win, (vid) => {
  let item = document.querySelector('[data-e2e=feed-active-video]');
  if (!item) {
    item = document.createElement('div');
    item.dataset.e2e = 'feed-active-video';
    item.style.cssText = 'position:fixed;left:0;top:0;width:300px;height:200px';
    const video = document.createElement('video');
    Object.defineProperty(video, 'readyState', { value: 4 });
    Object.defineProperty(video, 'paused', { value: false });
    item.append(video);
    document.body.append(item);
  }
  item.dataset.e2eVid = vid;
}, id);
const stop = (win) => run(win, () => document.querySelector('[data-e2e=feed-active-video]').remove());
async function watch(win, ids) {
  for (const id of ids) { await show(win, id); await delay(SEEN_MS); }
}

/** All stored days, straight from the database. `seed` is written first. */
const records = (win, seed = []) => run(win, async (rows) => {
  const db = await new Promise((resolve) => {
    const request = indexedDB.open('douyin-enhancer-stats');
    request.onsuccess = () => resolve(request.result);
  });
  const tx = db.transaction('dailyStats', 'readwrite');
  rows.forEach((row) => tx.objectStore('dailyStats').put(row));
  const all = await new Promise((resolve) => {
    const request = tx.objectStore('dailyStats').getAll();
    request.onsuccess = () => resolve(request.result);
  });
  db.close();
  return all;
}, seed);
const today = async (win) => (await records(win)).at(-1);

const cases = {
  async 'two windows add up'() {
    const ses = newSession('two');
    const [a, b] = [await openPage(ses), await openPage(ses)];
    await watch(a, ['a1', 'a2', 'a3']);
    await stop(a); await delay(SAVED_MS);
    await watch(b, ['b1', 'b2']);
    await stop(b); await delay(SAVED_MS);
    assert.equal((await today(b)).videoCount, 5);
    // The one that was idle meanwhile holds an old total; its next save must not restore it.
    await watch(a, ['a4']);
    await stop(a); await delay(SAVED_MS);
    const total = await today(a);
    assert.equal(total.videoCount, 6);
    assert.ok(total.watchTimeSec >= 2 && total.watchTimeSec <= 6, `watched ${total.watchTimeSec}s`);
  },

  async 'nothing counts while the window cannot be seen'() {
    const win = await openPage(newSession('away'));
    await watch(win, ['seen']);
    await setCovered(win, true); await delay(SAVED_MS);
    const before = await today(win);
    await watch(win, ['autoplay-1', 'autoplay-2', 'autoplay-3', 'current']);
    await delay(SAVED_MS);
    const after = await today(win);
    assert.equal(before.videoCount, 1);
    assert.deepEqual(after, before);
    // Back again: only the video on screen counts, and time runs on.
    await setCovered(win, false); await delay(1500 + SAVED_MS);
    const back = await today(win);
    assert.equal(back.videoCount, 2);
    assert.ok(back.watchTimeSec > before.watchTimeSec);
  },

  async 'the blank page repair keeps the history'() {
    const ses = newSession('repair');
    const healthy = await openPage(ses);
    const history = { date: '2026-01-05', videoCount: 1488, watchTimeSec: 23000 };
    await records(healthy, [history]);
    await watch(healthy, ['h1']);
    await delay(SAVED_MS);
    const blank = await openPage(ses, { enhancer: false });
    await run(blank, () => localStorage.setItem('site-state', 'broken'));
    const applied = await applyLadderStep(ses, ORIGIN, 1, blank.webContents);
    assert.deepEqual(applied.stepFailures, []);
    await blank.loadURL(`${ORIGIN}/`);
    assert.equal(await run(blank, () => localStorage.getItem('site-state')), null, 'the repair still clears');
    assert.deepEqual((await records(blank)).find((row) => row.date === history.date), history);
    // The other window lost its connection to the database and must keep saving anyway.
    await watch(healthy, ['h2']);
    await stop(healthy); await delay(SAVED_MS);
    assert.equal((await today(healthy)).videoCount, 2);
  },

  async 'the panel shows every number, any day, and labels on their own weekday'() {
    const win = await openPage(newSession('panel'));
    const day = new Date();
    day.setDate(day.getDate() - 5);
    const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
    await run(win, () => {
      const bar = document.createElement('div');
      bar.className = 'douyin-player-controls-right';
      bar.innerHTML = '<dy-icon class="douyin-player-autoplay-setting"></dy-icon>';
      document.body.append(bar);
    });
    await show(win, 'v'); await delay(SAVED_MS);
    await records(win, [{ date, videoCount: 12000, watchTimeSec: 3600, skipAdCount: 7 }]);
    const panel = await run(win, async () => {
      const wait = () => new Promise((resolve) => setTimeout(resolve, 600));
      const text = (selector) => document.querySelector(selector).textContent.replace(/\s+/g, ' ');
      document.querySelector('.stats-summary-button').dispatchEvent(new Event('pointerdown'));
      await wait();
      const today = text('.stats-summary-grid');
      document.querySelector('[data-range=all]').click();
      await wait();
      const days = [...document.querySelectorAll('[data-day]')];
      days[24].dispatchEvent(new Event('mouseenter'));
      const cells = [...document.querySelector('.stats-heatmap-cells').children];
      return {
        today, all: text('.stats-summary-grid'), days: days.length, picked: text('.stats-daily-picked'),
        rows: [...document.querySelector('.stats-heatmap-days').children].map((label, row) => {
          const cell = cells.find((item, index) => index % 7 === row && item.title);
          return [label.textContent, new Date(`${cell.title.split(' ')[0]}T12:00`).getDay()];
        }),
      };
    });
    // Zeros are shown too: leaving them out looked like the feature was gone.
    for (const label of ['跳过直播', '跳过广告', '关键字屏蔽', 'AI点赞', '极速跳过']) assert.match(panel.today, new RegExp(`${label} 0`));
    assert.match(panel.today, /刷视频数 1 条.*看直播时长 0 秒/);
    assert.match(panel.all, /刷视频数 12,001 条.*看直播时长 1 小时 0 分.*跳过广告 7/);
    assert.equal(panel.days, 30);
    assert.match(panel.picked, new RegExp(`${day.getMonth() + 1}月${day.getDate()}日.*视频 1 小时 0 分 直播 0 秒 刷了 12,000 条`));
    assert.equal(panel.rows.length, 7);
    for (const [label, weekday] of panel.rows) if (label) assert.equal(label, `周${'日一二三四五六'[weekday]}`);
    assert.ok(panel.rows.filter(([label]) => label).length >= 3);
  },
};

app.whenReady().then(async () => {
  const results = await Promise.allSettled(Object.values(cases).map((test) => test()));
  Object.keys(cases).forEach((name, index) => {
    const { status, reason } = results[index];
    console.log(`${status === 'fulfilled' ? '  ok ' : '  FAIL'} ${name}`, reason ? reason.stack || reason : '');
  });
  clearTimeout(timeout);
  const passed = results.every((result) => result.status === 'fulfilled');
  if (passed) console.log(`STATS=passed: ${Object.keys(cases).join(', ')}`);
  app.exit(passed ? 0 : 1);
}).catch((error) => { console.error(error); app.exit(1); });
