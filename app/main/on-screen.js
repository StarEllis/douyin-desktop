'use strict';

/**
 * Can the user see any part of this window?
 *
 * The page cannot tell: `backgroundThrottling: false` keeps it "visible" behind other windows
 * and even minimized, which playback depends on. So each window that asks gets a sentinel - a
 * 1x1 view that *is* throttled, whose own visibility is therefore Chromium's answer for the
 * window: hidden when it is completely covered or minimized, visible when any part shows.
 *
 * Needs Chromium's occlusion tracking, which `disable-backgrounding-occluded-windows` turns
 * off; that is why lifecycle.js no longer sets it.
 */

const path = require('node:path');
const { WebContentsView } = require('electron');

/** @type {WeakMap<object, boolean>} */
const onScreen = new WeakMap();

function attachSentinel(win) {
  onScreen.set(win, true);
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'on-screen-sentinel.js'),
      backgroundThrottling: true,
      // Loading it must not take the keyboard away from the page.
      focusOnNavigation: false,
    },
  });
  const { webContents } = view;
  view.setBackgroundColor('#00000000');
  view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
  win.contentView.addChildView(view);
  webContents.ipc.on('sentinel-visible', (_event, visible) => {
    if (win.isDestroyed()) return;
    onScreen.set(win, visible === true);
    win.webContents.send('window-on-screen', visible === true);
  });
  // A view's page is not closed along with its window.
  win.once('closed', () => { if (!webContents.isDestroyed()) webContents.close(); });
  webContents.loadURL('about:blank').catch(() => {});
}

/** The current answer; later changes are sent to the page as `window-on-screen`. */
function isOnScreen(win) {
  if (!onScreen.has(win)) attachSentinel(win);
  return onScreen.get(win);
}

module.exports = { isOnScreen };
