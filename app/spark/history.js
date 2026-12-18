'use strict';

/**
 * Per-friend daily outcomes (`userData/spark-history.json`), kept 60 days.
 *
 * Separate from settings.json on purpose: this grows every day, and settings.json is
 * rewritten on every menu click. One entry per friend per Beijing day; a later run on the
 * same day replaces the earlier entry for that friend, so the file says how the day ended.
 */

const fs = require('node:fs');
const path = require('node:path');

const KEEP_DAYS = 60;

function readHistory(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data.filter((e) => e && typeof e.day === 'string' && typeof e.uid === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * @param {string} file
 * @param {string} dayKey Beijing `YYYY-MM-DD`
 * @param {Array<{uid,name,status,spark?,reason?,video?}>} entries
 * @param {number} now epoch ms
 */
function appendHistory(file, dayKey, entries, now = Date.now(), keepDays = KEEP_DAYS) {
  const cutoff = new Date(Date.parse(`${dayKey}T00:00:00Z`) - (keepDays - 1) * 86400000).toISOString().slice(0, 10);
  const fresh = new Set(entries.map((e) => e.uid));
  const kept = readHistory(file).filter((e) => e.day >= cutoff && !(e.day === dayKey && fresh.has(e.uid)));
  const next = kept.concat(entries.map((e) => ({
    day: dayKey,
    at: now,
    uid: e.uid,
    name: e.name,
    status: e.status,
    ...(e.spark ? { spark: e.spark } : {}),
    ...(e.reason ? { reason: e.reason } : {}),
    ...(e.video ? { video: e.video } : {}),
  })));
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 1), 'utf8');
    return true;
  } catch {
    return false;
  }
}

module.exports = { KEEP_DAYS, appendHistory, readHistory };
