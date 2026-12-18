'use strict';

/**
 * Reading what Douyin shows about a friend, and keeping the friend list. Pure.
 *
 * The streak badge (`.commonStreakstreakContainer`, on both the share panel and the chat
 * list) comes in three shapes, measured 2026-12-18:
 *
 *   - lit:     the `chat_days_normal` flame icon and the day count, e.g. `34`
 *   - gray:    the `flame_icon/normal/gray_normal.png` icon and the day count, e.g. `3`
 *   - relight: the same gray icon and `重燃中 1/3` (the streak broke; this is the rescue)
 *
 * What gray-with-a-count means exactly is Douyin's business; it is recorded as seen.
 */

/**
 * @param {string|null} text the badge's text content
 * @param {string|null} iconSrc the badge icon's `src`
 * @returns {{ kind: 'lit'|'gray'|'relight'|'none', days: number|null, relight: {n:number, of:number}|null }}
 */
function parseSparkBadge(text, iconSrc) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const relight = /重燃中\s*(\d+)\s*\/\s*(\d+)/.exec(t);
  if (relight) return { kind: 'relight', days: null, relight: { n: Number(relight[1]), of: Number(relight[2]) } };
  const days = /^(\d+)$/.exec(t);
  if (!days) return { kind: 'none', days: null, relight: null };
  const gray = /gray/i.test(String(iconSrc || ''));
  return { kind: gray ? 'gray' : 'lit', days: Number(days[1]), relight: null };
}

/** Short text for a menu label. */
function formatSpark(spark) {
  if (!spark || spark.kind === 'none') return '';
  if (spark.kind === 'relight') return `重燃中 ${spark.relight.n}/${spark.relight.of}`;
  return spark.kind === 'gray' ? `灰 ${spark.days}` : `🔥${spark.days}`;
}

/**
 * Merge a fresh sync into the stored list.
 *
 * Identity is the user id, never the name: names change, and two friends can share one.
 * Selections survive a sync. A selected friend the sync did not see is kept and flagged
 * rather than dropped - losing someone's streak because a list failed to load is the worse
 * failure.
 *
 * @param {Array<{uid,name,selected,spark}>} stored
 * @param {Array<{uid,name,spark}>} synced
 */
function mergeFriends(stored, synced) {
  const byUid = new Map(stored.map((f) => [f.uid, f]));
  const seen = new Set();
  const out = [];
  for (const s of synced) {
    if (!s || !s.uid || seen.has(s.uid)) continue;
    seen.add(s.uid);
    const prev = byUid.get(s.uid);
    out.push({ uid: s.uid, name: s.name || (prev && prev.name) || s.uid, selected: Boolean(prev && prev.selected), spark: s.spark || null, missing: false });
  }
  for (const f of stored) {
    if (seen.has(f.uid) || !f.selected) continue;
    out.push({ ...f, missing: true });
  }
  return out;
}

/** Update the spark of known friends from a run's observations, without touching selection. */
function updateSparks(friends, observed) {
  const byUid = new Map(observed.filter((o) => o && o.uid && o.spark).map((o) => [o.uid, o.spark]));
  return friends.map((f) => (byUid.has(f.uid) ? { ...f, spark: byUid.get(f.uid), missing: false } : f));
}

/**
 * Is this feed slide one to share? A live room, an ad or an image post is not.
 * @param {{ vid?: string|null, live?: boolean, ad?: boolean, video?: boolean }} slide
 */
function isShareableSlide(slide) {
  return Boolean(slide && slide.vid && slide.video && !slide.live && !slide.ad);
}

module.exports = { formatSpark, isShareableSlide, mergeFriends, parseSparkBadge, updateSparks };
