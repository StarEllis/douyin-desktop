'use strict';

/**
 * The main windows, and everything that has to be wired to each of them.
 *
 * There can be several (launching the app again opens another one), all in this one process
 * because they share one profile. This module owns the references so no other module has to:
 * `getMainWindow()` is the one the user is working in. Everything that
 * watches the page - navigation diagnostics, the blank-page repair, the frozen-page
 * prompt - is attached here, in one place, which is also the only place that needs to
 * know the web preferences and why they are what they are.
 */

const path = require('node:path');
const { BrowserWindow, dialog, session } = require('electron');
const { APP_NAME, HOME_URL, ICON_PATH } = require('../platform/constants');
const { loadingDocument } = require('../platform/loading-document');
const log = require('../diagnostics/logger');
const { attachPageDiagnostics } = require('../diagnostics/page-diagnostics');
const { attachResponsivenessHandlers } = require('../recovery/responsiveness');
const { attachBlankPageRecovery } = require('../recovery/blank-page');
const { titlesFor } = require('./titles');
const { setRepairStatus } = require('./title-state');
const { clearCommands, hasSameCommands, scheduleMenuRebuild } = require('./userscript-menu');

/** How far a new window is shifted from the current one, so it does not cover it exactly. */
const CASCADE_OFFSET = 32;

/** Every open main window, most recently focused first. Douyin's own popups are not in here. */
let mainWindows = [];
/** The page whose commands the menu is showing. */
let menuContents = null;

function getMainWindows() {
  return mainWindows.filter((win) => !win.isDestroyed());
}

/** The main window the user is in (or was in last), or null when there is none. */
function getMainWindow() {
  return getMainWindows()[0] || null;
}

/** For changes that apply to the whole app rather than to one page. */
function reloadMainWindows() {
  for (const win of getMainWindows()) win.webContents.reload();
}

/** Reorder or drop windows, and refresh the menu if it now belongs to a different page. */
function setMainWindows(next) {
  mainWindows = next;
  const previous = menuContents;
  menuContents = getMainWindow()?.webContents ?? null;
  // Only when the entries really differ: a rebuild closes a menu the user has just opened,
  // and clicking the menu of an unfocused window focuses it at the same moment.
  if (!hasSameCommands(previous, menuContents)) scheduleMenuRebuild();
}

/**
 * Offer a reload when the renderer really is blocked.
 *
 * Douyin's own dialogs can leave the page unresponsive (recovery/responsiveness.js
 * explains the chain), so the alternative to this prompt is a dead window.
 */
function attachFrozenPageRecovery(win) {
  return attachResponsivenessHandlers(win.webContents, {
    confirmReload: async () => {
      const result = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['继续等待', '重新加载页面'],
        defaultId: 1,
        cancelId: 0,
        noLink: true,
        title: '页面无响应',
        message: '抖音页面暂时无响应。',
        detail: '这通常是网页自身脚本卡住（例如弹窗按钮的处理逻辑出错）。重新加载页面即可恢复。',
      });
      return result.response === 1;
    },
    log: (message, error) => log.error(message, { error: String((error && error.message) || error) }),
  });
}

async function createWindow() {
  const current = getMainWindow()?.getNormalBounds();
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    ...(current && { x: current.x + CASCADE_OFFSET, y: current.y + CASCADE_OFFSET }),
    minWidth: 1000,
    minHeight: 650,
    title: APP_NAME,
    icon: ICON_PATH,
    backgroundColor: '#050505',
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: false,
      // The interface is Chinese, so spellcheck has nothing to offer here - and Electron's default
      // is `true`, which means it will fetch a dictionary on demand and then check every editable
      // field. It also draws red squiggles under perfectly good Chinese text in the search and
      // comment boxes. Not measured (the cost is small and intermittent, which is exactly the
      // shape a benchmark reports as noise), so this is adopted on the rationale, not a number.
      spellcheck: false,
      // Chromium throttles timers and requestAnimationFrame for windows it considers
      // occluded or hidden, and Electron enables that by default. Douyin's own dialogs
      // close from a timer-driven state update (the "是否保存登录信息？" prompt), so once
      // throttling kicks in the dialog stays on screen and its mask keeps swallowing
      // clicks - the page looks frozen and only a reload recovers. Opening DevTools also
      // clears it, which is the tell-tale sign: DevTools is what disables throttling.
      // With several windows open, one playing a stream behind another is the normal case.
      //
      // Measured with tools/inspect/occlusion-probe.js (per-second sampling, two runs each way):
      // fully covered, `true` gives 0 frames/s with timers clamped to 1/s and the page told
      // `hidden`, while `false` gives full frames and full-rate timers with the page staying
      // `visible`. So the preference is doing real work, and the page never being told it is
      // hidden is the mechanism. Minimized still drops rAF to 1/s in both cases - that one is
      // just "there is nothing to paint", and timers keep running.
      backgroundThrottling: false,
    },
  });

  const contents = win.webContents;
  setMainWindows([win, ...mainWindows]);
  win.on('focus', () => setMainWindows([win, ...mainWindows.filter((other) => other !== win)]));
  win.on('closed', () => {
    setMainWindows(mainWindows.filter((other) => other !== win));
    clearCommands(contents);
  });

  attachFrozenPageRecovery(win);
  attachPageDiagnostics(contents, log);
  attachBlankPageRecovery(contents, {
    session: session.defaultSession,
    log: (level, message, data) => log[level]?.(message, data),
    // A black window with no feedback reads as a frozen app, and a user who thinks it is
    // frozen closes it - which is exactly what happened on 2026-09-20 21:45, three
    // seconds into a repair that was working. Say what is going on in the title bar.
    onStatus: (status) => {
      if (win.isDestroyed()) return;
      // Recorded as well as displayed: web-contents-guard.js answers every
      // page-title-updated with the same lookup, so the page cannot wipe the notice.
      setRepairStatus(contents, status);
      win.setTitle(titlesFor(status));
    },
    onRecovered: (info) => {
      if (info.failed) {
        log.error('无法清除站点数据', { round: info.round, error: info.failed });
        return;
      }
      log.warn('页面加载为空，已清除站点数据并重新加载', {
        round: info.round,
        actions: info.actions,
        removedCookies: info.removedCookies,
      });
    },
  });

  // Something to look at immediately, instead of a black rectangle that reads as a crash.
  // Measured cost, A/B on the same machine: ~245 ms before the real navigation starts. It
  // buys ~1.8 s of feedback in the packaged build, so the trade is not close.
  await win.loadURL(loadingDocument());

  await win.loadURL(HOME_URL);
  win.setTitle(APP_NAME);
  return win;
}

/** Open another window next to the existing ones. Never rejects. */
async function openNewWindow() {
  try {
    await createWindow();
  } catch (error) {
    // Closing the window while it is still loading ends up here too.
    log.warn('新窗口未完成加载', { error: String((error && error.message) || error) });
  }
}

module.exports = { createWindow, getMainWindow, getMainWindows, openNewWindow, reloadMainWindows };
