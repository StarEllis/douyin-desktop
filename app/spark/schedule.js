'use strict';

/**
 * When the daily spark share runs. Pure: no electron, no clock of its own.
 *
 * Douyin's streak day turns over at midnight **Beijing time**, whatever the computer's
 * clock says. The machine this was written for runs on US Eastern, where that midnight
 * falls at 11:00 (12:00 in summer) - so "today" here is always the Beijing date, and the
 * send windows are Beijing times too. China has no daylight saving, so the offset is fixed.
 */

const BEIJING_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const MINUTE_MS = 60 * 1000;

/** Send windows, in minutes after Beijing midnight. Each stays inside one Beijing day. */
const WINDOWS = Object.freeze({
  '07-09': { from: 7 * 60, to: 9 * 60 },
  '09-12': { from: 9 * 60, to: 12 * 60 },
  '12-14': { from: 12 * 60, to: 14 * 60 },
  '18-21': { from: 18 * 60, to: 21 * 60 },
  '21-23': { from: 21 * 60, to: 23 * 60 + 30 },
});
const DEFAULT_WINDOW = '09-12';

/** A failed run is retried this long after it ended, at most MAX_ATTEMPTS runs a day. */
const RETRY_DELAY_MS = 10 * MINUTE_MS;
const MAX_ATTEMPTS = 3;

/** After launch, wait this long before a catch-up run, so the main window settles first. */
const STARTUP_GRACE_MS = 90 * 1000;

/** `YYYY-MM-DD` of the Beijing day containing `ms`. */
function beijingDayKey(ms) {
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

/** Epoch ms of Beijing 00:00 on the day containing `ms`. */
function beijingDayStart(ms) {
  return Math.floor((ms + BEIJING_OFFSET_MS) / DAY_MS) * DAY_MS - BEIJING_OFFSET_MS;
}

/** Epoch ms of Beijing 00:00 on `dayKey`. */
function dayKeyStart(dayKey) {
  return Date.parse(`${dayKey}T00:00:00Z`) - BEIJING_OFFSET_MS;
}

function windowOf(id) {
  return WINDOWS[id] || WINDOWS[DEFAULT_WINDOW];
}

/**
 * Pick today's send time: a random minute inside the window. Called once per Beijing day
 * and persisted, so a restart does not re-roll it.
 */
function planFor(dayKey, windowId, rng = Math.random) {
  const w = windowOf(windowId);
  const minute = w.from + Math.floor(rng() * (w.to - w.from));
  return { day: dayKey, window: WINDOWS[windowId] ? windowId : DEFAULT_WINDOW, at: dayKeyStart(dayKey) + minute * MINUTE_MS };
}

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (minutes) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
/** `HH:MM` in the computer's own time zone. */
const localHHMM = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** `HH:MM` in Beijing time. */
const beijingHHMM = (ms) => new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(11, 16);

/**
 * Menu label for a window: Beijing times, with the matching local times alongside, worked
 * out for the Beijing day containing `refMs` (DST on the local side can move them).
 */
function windowLabel(windowId, refMs) {
  const w = windowOf(windowId);
  const start = beijingDayStart(refMs);
  const local = `${localHHMM(start + w.from * MINUTE_MS)}–${localHHMM(start + w.to * MINUTE_MS)}`;
  const beijing = `${hhmm(w.from)}–${hhmm(w.to)}`;
  return local === beijing ? `北京 ${beijing}` : `北京 ${beijing}（本地 ${local}）`;
}

/** Fill in whatever a settings file written by an older build, or by hand, is missing. */
function normalizeState(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: s.enabled === true,
    window: WINDOWS[s.window] ? s.window : DEFAULT_WINDOW,
    friends: Array.isArray(s.friends)
      ? s.friends.filter((f) => f && typeof f.uid === 'string' && f.uid).map((f) => ({
        uid: f.uid,
        name: typeof f.name === 'string' ? f.name : f.uid,
        selected: f.selected === true,
        spark: f.spark && typeof f.spark === 'object' ? f.spark : null,
        missing: f.missing === true,
      }))
      : [],
    plan: s.plan && typeof s.plan.day === 'string' && Number.isFinite(s.plan.at) ? s.plan : null,
    // Today's progress: which selected friends are already taken care of.
    today: s.today && typeof s.today.day === 'string' ? {
      day: s.today.day,
      done: Array.isArray(s.today.done) ? s.today.done.filter((x) => typeof x === 'string') : [],
      attempts: Number.isFinite(s.today.attempts) ? s.today.attempts : 0,
      nextAt: Number.isFinite(s.today.nextAt) ? s.today.nextAt : 0,
      blocked: s.today.blocked === true,
      lastError: typeof s.today.lastError === 'string' ? s.today.lastError : null,
      finishedAt: Number.isFinite(s.today.finishedAt) ? s.today.finishedAt : 0,
    } : null,
    last: s.last && typeof s.last === 'object' ? s.last : null,
  };
}

/** The selected friends that still need a share today. */
function pendingFriends(state, dayKey) {
  const done = state.today && state.today.day === dayKey ? new Set(state.today.done) : new Set();
  return state.friends.filter((f) => f.selected && !done.has(f.uid));
}

/**
 * What the scheduler should do now.
 *
 * @returns {{ action: 'off'|'wait'|'run'|'done'|'blocked'|'gave-up'|'empty', day: string,
 *             plan: object|null, newPlan: boolean, catchUp?: boolean, reason?: string }}
 */
function decide(state, now, { startedAt = 0, rng = Math.random } = {}) {
  const day = beijingDayKey(now);
  if (!state.enabled) return { action: 'off', day, plan: state.plan, newPlan: false };

  let plan = state.plan;
  let newPlan = false;
  if (!plan || plan.day !== day || plan.window !== state.window) {
    plan = planFor(day, state.window, rng);
    newPlan = true;
  }

  const today = state.today && state.today.day === day ? state.today : null;
  const result = (action, extra = {}) => ({ action, day, plan, newPlan, ...extra });

  if (!state.friends.some((f) => f.selected)) return result('empty');
  if (today && today.blocked) return result('blocked');
  if (pendingFriends(state, day).length === 0) return result('done');
  if (today && today.attempts >= MAX_ATTEMPTS) return result('gave-up');
  if (now < plan.at) return result('wait');
  if (today && now < today.nextAt) return result('wait', { reason: 'retry' });
  // A catch-up run right after launch waits for the main window to settle first.
  if (startedAt && now - startedAt < STARTUP_GRACE_MS) return result('wait', { reason: 'startup' });
  return result('run', { catchUp: now - plan.at > 5 * MINUTE_MS });
}

/**
 * Fold one run's outcome into today's progress.
 *
 * `results` items are `{ uid, status }` with status one of sent / manual / failed / dry.
 * Sent and manual both count as done for the day; a dry run changes nothing.
 */
function applyRun(state, dayKey, { results = [], captcha = false, error = null, mode = 'send' }, now) {
  if (mode !== 'send') return state;
  const prev = state.today && state.today.day === dayKey ? state.today : { day: dayKey, done: [], attempts: 0, nextAt: 0, blocked: false };
  const done = new Set(prev.done);
  for (const r of results) if (r.status === 'sent' || r.status === 'manual') done.add(r.uid);
  const failed = results.some((r) => r.status === 'failed') || Boolean(error);
  const today = {
    day: dayKey,
    done: [...done],
    attempts: prev.attempts + 1,
    nextAt: failed ? now + RETRY_DELAY_MS : 0,
    blocked: Boolean(captcha) || prev.blocked,
    lastError: error || (failed ? '部分好友发送失败' : null),
    finishedAt: now,
  };
  return { ...state, today };
}

module.exports = {
  BEIJING_OFFSET_MS,
  DEFAULT_WINDOW,
  MAX_ATTEMPTS,
  RETRY_DELAY_MS,
  STARTUP_GRACE_MS,
  WINDOWS,
  applyRun,
  beijingDayKey,
  beijingDayStart,
  beijingHHMM,
  dayKeyStart,
  decide,
  localHHMM,
  normalizeState,
  pendingFriends,
  planFor,
  windowLabel,
};
