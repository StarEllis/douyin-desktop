'use strict';

/**
 * What 体验增强's statistics need from the app: whether the window can be seen, and the time
 * spent watching live streams.
 *
 * Live time is kept by the main process rather than in the script's own database, because live
 * rooms are on another origin (live.douyin.com) and a database cannot be shared across origins.
 */

const { ipcRenderer } = require('electron');

const SAMPLE_MS = 1000;
const REPORT_MS = 5000;
/** Smaller than this is a thumbnail or a hover preview, not something being watched. */
const MIN_PLAYER_WIDTH = 300;

function isLivePage({ hostname, pathname }) {
  return hostname === 'live.douyin.com'
    || (hostname === 'www.douyin.com' && /^\/(?:root|follow)\/live(?:\/|$)/.test(pathname));
}

/** Is a live stream playing in view - in a live page, or as a card in the feed? */
function isLivePlaying() {
  const roots = isLivePage(location) ? [document] : document.querySelectorAll('[data-e2e="feed-live"]');
  return [...roots].some((root) => [...root.querySelectorAll('video')].some((video) => {
    if (video.paused || video.readyState < 2) return false;
    const rect = video.getBoundingClientRect();
    const middle = rect.top + rect.height / 2;
    return rect.width >= MIN_PLAYER_WIDTH && middle > 0 && middle < window.innerHeight;
  }));
}

function installWatchBridge() {
  // Read by the script's LOCAL PATCHes.
  window.__douyinDesktopOnScreen = ipcRenderer.sendSync('get-window-on-screen') !== false;
  window.__douyinDesktopLiveWatch = () => ipcRenderer.sendSync('get-live-watch') || {};
  ipcRenderer.on('window-on-screen', (_event, visible) => { window.__douyinDesktopOnScreen = visible; });

  let last = Date.now();
  let watchedMs = 0;
  const report = () => {
    if (watchedMs > 0) ipcRenderer.send('live-watched', watchedMs);
    watchedMs = 0;
  };
  setInterval(() => {
    const now = Date.now();
    const elapsed = now - last;
    last = now;
    // A long gap is the computer sleeping, not someone watching.
    if (elapsed > 0 && elapsed <= REPORT_MS && window.__douyinDesktopOnScreen && isLivePlaying()) watchedMs += elapsed;
    if (watchedMs >= REPORT_MS) report();
  }, SAMPLE_MS);
  window.addEventListener('pagehide', report);
}

module.exports = { installWatchBridge };
