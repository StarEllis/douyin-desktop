'use strict';

/** Milliseconds of live streams watched per local day (`userData/live-watch.json`). */

const fs = require('node:fs');
const { LIVE_WATCH_PATH } = require('../platform/constants');
const log = require('../diagnostics/logger');

/** One report from a page covers about 5 s; anything far above that is not a real one. */
const MAX_REPORT_MS = 60000;

let days = null;

function readLiveWatch() {
  if (!days) {
    try {
      days = JSON.parse(fs.readFileSync(LIVE_WATCH_PATH, 'utf8')) || {};
    } catch {
      days = {};
    }
  }
  return days;
}

function addLiveWatch(ms, now = new Date()) {
  if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_REPORT_MS) return;
  const pad = (value) => String(value).padStart(2, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  readLiveWatch();
  days[day] = (days[day] || 0) + Math.round(ms);
  try {
    // Renamed into place, so a crash mid-write cannot lose the history.
    fs.writeFileSync(`${LIVE_WATCH_PATH}.tmp`, JSON.stringify(days), 'utf8');
    fs.renameSync(`${LIVE_WATCH_PATH}.tmp`, LIVE_WATCH_PATH);
  } catch (error) {
    log.error('保存直播时长失败', { error: String((error && error.message) || error) });
  }
}

module.exports = { addLiveWatch, readLiveWatch };
