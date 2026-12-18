'use strict';

/**
 * One run of the spark share, in a window of its own.
 *
 * The window is hidden (shown only for a dry run), muted, and has **no preload** - so the
 * userscript and the experience enhancer never load into it and the page is Douyin's own.
 * It shares `session.defaultSession` with the main window, which is where the login is; and
 * `lifecycle.js` hardens it like every other webContents (`web-contents-created`).
 *
 * A run, in order:
 *
 *   1. 私信页: who among the targets did I already message today (Beijing)? Read from the IM
 *      model, without opening any conversation (opening one marks it read). Those are
 *      skipped. A friend whose history cannot be read is sent to anyway: a duplicate is
 *      cheaper than a broken streak.
 *   2. 推荐页: move down a random number of videos, past live rooms, ads and image posts.
 *   3. 分享面板: for each remaining target, find the row by user id (or through the search
 *      box) and press 分享. Random 3-8 s between friends.
 *   4. 私信页 again: confirm each share by a message of ours carrying that video's id.
 *      Unconfirmed counts as failed; the retry starts at step 1, so if the share did land
 *      it is found there and not sent twice.
 *
 * A visible verification challenge stops everything: the window is shown and left open for
 * the user, and the day is marked blocked. Nothing here tries to get past one.
 *
 * The page side of each step lives in spark/page-steps.js, which also explains the two
 * things a step must never do (scroll the share panel's list; open a conversation).
 */

const fs = require('node:fs');
const path = require('node:path');
const { BrowserWindow, Notification } = require('electron');
const { HOME_URL, SPARK_CAPTURE_DIR } = require('../platform/constants');
const log = require('../diagnostics/logger');
const { PROBE, isCaptchaState, withTimeout } = require('../recovery/blank-page');
const { SELECTORS, stepExpression } = require('../spark/page-steps');
const { todayStatus, verifyShared } = require('../spark/chat');
const { parseSparkBadge } = require('../spark/panel');
const { beijingDayKey, beijingDayStart } = require('../spark/schedule');

const CHAT_URL = 'https://www.douyin.com/chat';
const LOAD_TIMEOUT_MS = 30000;
const STEP_TIMEOUT_MS = 45000;
const RUN_BUDGET_MS = 4 * 60 * 1000;
const KEEP_CAPTURES = 40;

/** Toast texts that mean the share did not go through. */
const FAILURE_TOAST = /失败|频繁|稍后再试/;

let running = false;

class CaptchaError extends Error {}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const errorText = (error) => String((error && error.message) || error);

function notify(body) {
  try {
    if (Notification.isSupported()) new Notification({ title: '续火花', body }).show();
  } catch {
    // A notification is a courtesy; the log has the facts.
  }
}

function isRunning() {
  return running;
}

function createRunWindow(visible) {
  const win = new BrowserWindow({
    show: visible,
    width: 1280,
    height: 860,
    title: '续火花',
    skipTaskbar: !visible,
    autoHideMenuBar: true,
    webPreferences: {
      // No preload: see the header. Isolation on, because nothing of ours runs in the page
      // except what executeJavaScript sends, and that runs in the main world regardless.
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  win.setMenu(null);
  win.webContents.setAudioMuted(true);
  return win;
}

/** Keep the capture folder bounded: newest KEEP_CAPTURES files. */
function pruneCaptures() {
  try {
    const files = fs.readdirSync(SPARK_CAPTURE_DIR)
      .map((name) => ({ name, at: fs.statSync(path.join(SPARK_CAPTURE_DIR, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const f of files.slice(KEEP_CAPTURES)) fs.rmSync(path.join(SPARK_CAPTURE_DIR, f.name), { force: true });
  } catch {
    // Housekeeping only.
  }
}

/** Screenshot plus a DOM outline of where things stood, for a failed step. */
async function captureFailure(win, runId, label) {
  if (!win || win.isDestroyed()) return null;
  try {
    fs.mkdirSync(SPARK_CAPTURE_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const base = path.join(SPARK_CAPTURE_DIR, `${stamp}-${runId}-${label}`);
    const image = await withTimeout(win.webContents.capturePage(), 5000, null);
    if (image && !image.isEmpty()) fs.writeFileSync(`${base}.png`, image.toPNG());
    const outline = await withTimeout(win.webContents.executeJavaScript(stepExpression('outline'), true), 5000, null)
      .catch(() => null);
    if (outline) fs.writeFileSync(`${base}.json`, JSON.stringify(outline, null, 1), 'utf8');
    pruneCaptures();
    return base;
  } catch (error) {
    log.warn('续火花：保存失败现场时出错', { error: errorText(error) });
    return null;
  }
}

/**
 * Run once.
 *
 * @param {{ mode: 'send'|'dry'|'sync', targets?: Array<{uid: string, name: string}>, skipCheck?: boolean }} options
 *   `skipCheck` sends even to friends already messaged today - for testing the share path
 *   by hand (from the main-process inspector); the menu never sets it.
 * @returns {Promise<object>} `{ ok, mode, runId, day, video, results, friends, captcha, error }`
 */
async function runSparkShare({ mode = 'send', targets = [], skipCheck = false } = {}) {
  if (running) return { ok: false, mode, error: '上一轮还没结束' };
  running = true;

  const runId = Date.now().toString(36).slice(-6);
  const startedAt = Date.now();
  const day = beijingDayKey(startedAt);
  const dayStart = beijingDayStart(startedAt);
  const deadline = startedAt + RUN_BUDGET_MS;
  const win = createRunWindow(mode === 'dry');
  const contents = win.webContents;
  let keepWindow = false;

  const trace = (level, step, data = {}) => log[level]('续火花', { run: runId, mode, step, ...data });

  const checkCaptcha = async () => {
    const state = await withTimeout(contents.executeJavaScript(PROBE, true), 8000, null).catch(() => null);
    // Stricter than the blank-page check on purpose: during a run, any *visible* challenge
    // frame is a challenge. The hidden one Douyin pre-creates is never visible.
    if (state && (isCaptchaState(state) || state.captchaFrameVisible === true)) throw new CaptchaError('需要验证');
  };

  const load = async (url) => {
    const t0 = Date.now();
    const outcome = await withTimeout(
      contents.loadURL(url).then(() => 'loaded', (error) => `load-error: ${errorText(error)}`),
      LOAD_TIMEOUT_MS,
      'load-timeout',
    );
    trace('info', 'load', { url, outcome, ms: Date.now() - t0 });
    await checkCaptcha();
  };

  const step = async (name, args = {}, label = name) => {
    if (Date.now() > deadline) throw new Error('本轮超时');
    const t0 = Date.now();
    const result = await withTimeout(
      contents.executeJavaScript(stepExpression(name, args), true).catch((error) => ({ ok: false, error: errorText(error) })),
      STEP_TIMEOUT_MS,
      { ok: false, error: 'step-timeout' },
    ) || { ok: false, error: 'no-result' };
    for (const [element, index] of Object.entries(result.via || {})) {
      if (index > 0) {
        trace('warn', label, { warning: '主选择器失效，用了备选', element, candidate: SELECTORS[element] && SELECTORS[element][index] });
      }
    }
    result.ms = Date.now() - t0;
    return result;
  };

  const results = new Map(targets.map((t) => [t.uid, { uid: t.uid, name: t.name, status: 'pending' }]));
  let video = null;
  let friends = null;
  let error = null;
  let captcha = false;

  try {
    if (mode === 'sync') {
      await load(CHAT_URL);
      const scan = await step('chatScan', { collectAll: true });
      trace(scan.ok ? 'info' : 'warn', 'sync', { ok: scan.ok, error: scan.error, count: scan.all && scan.all.length, steps: scan.steps, ms: scan.ms });
      if (!scan.ok) throw new Error(`读取私信列表失败：${scan.error}`);
      const byUid = new Map(scan.all.map((a) => [a.uid, a]));
      // The chat page only ever loads the most recent ~45 conversations, so a streak friend
      // can be missing from it. The share panel's first rows (recent contacts, unscrolled)
      // fill that in. Best effort: the chat list alone is still a usable result.
      try {
        await load(HOME_URL);
        const pick = await step('feedPick', { advance: 0 });
        const opened = pick.ok ? await step('openPanel', {}, 'panel') : pick;
        const panel = opened.ok ? await step('panelRows', {}, 'sync-panel') : opened;
        if (panel.ok) {
          for (const row of panel.rows) if (row.badge && row.uid && !byUid.has(row.uid)) byUid.set(row.uid, row);
        }
        trace(panel.ok ? 'info' : 'warn', 'sync-panel', { ok: panel.ok, error: panel.error, rows: panel.rows && panel.rows.length });
      } catch (error) {
        if (error instanceof CaptchaError) throw error;
        trace('warn', 'sync-panel', { error: errorText(error) });
      }
      friends = [...byUid.values()].map((a) => ({ uid: a.uid, name: a.name, spark: parseSparkBadge(a.badge && a.badge.text, a.badge && a.badge.icon) }));
      return { ok: true, mode, runId, day, friends };
    }

    // 1. Who did I already message today?
    await load(CHAT_URL);
    const pre = await step('chatScan', { uids: targets.map((t) => t.uid) }, 'check');
    const me = pre.ok ? pre.me : null;
    for (const t of targets) {
      const r = results.get(t.uid);
      const found = pre.ok && pre.found ? pre.found[t.uid] : null;
      if (found && found.badge) r.spark = parseSparkBadge(found.badge.text, found.badge.icon);
      r.check = found ? todayStatus(found.messages, { me, dayStart, lastAt: found.lastAt }) : 'not-in-list';
      if (r.check === 'sent' && !skipCheck) r.status = 'manual';
    }
    trace(pre.ok ? 'info' : 'warn', 'check', {
      ok: pre.ok,
      skipCheck,
      error: pre.error,
      ms: pre.ms,
      checks: [...results.values()].map((r) => `${r.name}:${r.check}`),
    });
    const toSend = targets.filter((t) => results.get(t.uid).status === 'pending');
    if (toSend.length === 0) return { ok: true, mode, runId, day, results: [...results.values()] };

    // 2. Pick a video.
    await load(HOME_URL);
    const pick = await step('feedPick', { advance: randInt(0, 4) });
    trace(pick.ok ? 'info' : 'warn', 'pick', { ok: pick.ok, error: pick.error, video: pick.slide, skips: pick.skips, ms: pick.ms });
    if (!pick.ok) {
      await captureFailure(win, runId, 'pick');
      throw new Error(`没有找到可分享的视频：${pick.error || '一直是直播或广告'}`);
    }
    video = { id: pick.slide.vid, author: pick.slide.author, desc: pick.slide.desc };

    // 3. Share.
    for (let i = 0; i < toSend.length; i++) {
      const t = toSend[i];
      const r = results.get(t.uid);
      const opened = await step('openPanel', {}, 'panel');
      if (!opened.ok) {
        r.status = 'failed';
        r.reason = opened.error;
        trace('warn', 'panel', { friend: t.name, error: opened.error, ms: opened.ms, capture: await captureFailure(win, runId, 'panel') });
        await checkCaptcha();
        continue;
      }
      const shared = await step('panelShare', { uid: t.uid, name: t.name, dry: mode === 'dry' }, 'share');
      if (shared.badge) r.spark = parseSparkBadge(shared.badge.text, shared.badge.icon);
      if (!shared.ok) {
        r.status = 'failed';
        r.reason = shared.error;
      } else if (mode === 'dry') {
        r.status = 'dry';
      } else if (shared.toast && FAILURE_TOAST.test(shared.toast)) {
        r.status = 'failed';
        r.reason = `抖音提示：${shared.toast}`;
      } else {
        r.status = 'clicked';
      }
      trace(r.status === 'failed' ? 'warn' : 'info', 'share', {
        friend: t.name,
        uid: t.uid,
        status: r.status,
        how: shared.how,
        toast: shared.toast,
        after: shared.after,
        error: shared.error,
        ms: shared.ms,
        capture: r.status === 'failed' ? await captureFailure(win, runId, 'share') : undefined,
      });
      await checkCaptcha();
      if (i < toSend.length - 1) await sleep(mode === 'dry' ? 500 : randInt(3000, 8000));
    }

    // 4. Confirm from the chat page.
    const clicked = [...results.values()].filter((r) => r.status === 'clicked');
    if (clicked.length) {
      await sleep(2500);
      await load(CHAT_URL);
      const post = await step('chatScan', { uids: clicked.map((r) => r.uid) }, 'verify');
      for (const r of clicked) {
        const found = post.ok && post.found ? post.found[r.uid] : null;
        const confirmed = Boolean(found) && verifyShared(found.messages, { me: post.me || me, since: startedAt, itemId: video.id });
        if (found && found.badge) r.spark = parseSparkBadge(found.badge.text, found.badge.icon);
        r.status = confirmed ? 'sent' : 'failed';
        if (!confirmed) r.reason = found ? '私信里没找到这条分享' : '发送后私信列表里找不到这个好友';
      }
      trace('info', 'verify', { ok: post.ok, ms: post.ms, results: clicked.map((r) => `${r.name}:${r.status}`) });
    }
  } catch (caught) {
    if (caught instanceof CaptchaError) {
      captcha = true;
      keepWindow = true;
      error = '抖音要求验证';
      trace('warn', 'captcha', { url: contents.getURL() });
      if (!win.isDestroyed()) {
        win.setSkipTaskbar(false);
        win.show();
        win.focus();
      }
    } else {
      error = errorText(caught);
      trace('error', 'run', { error, capture: await captureFailure(win, runId, 'error') });
    }
    for (const r of results.values()) {
      if (r.status === 'pending' || r.status === 'clicked') {
        r.status = 'failed';
        r.reason = r.reason || error;
      }
    }
  } finally {
    if (!keepWindow && !win.isDestroyed()) {
      // A dry run is meant to be watched: leave the last state up for a moment.
      if (mode === 'dry') await sleep(3000);
      if (!win.isDestroyed()) win.destroy();
    }
    running = false;
  }

  const list = [...results.values()];
  const ok = !error && !list.some((r) => r.status === 'failed');
  trace(ok ? 'info' : 'warn', 'done', { ok, error, video: video && video.id, ms: Date.now() - startedAt, results: list.map((r) => `${r.name}:${r.status}`) });
  return { ok, mode, runId, day, video, results: list, friends, captcha, error };
}

module.exports = { CHAT_URL, isRunning, notify, runSparkShare };
