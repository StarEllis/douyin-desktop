'use strict';

/**
 * The daily spark share: when it runs, and what is remembered between runs.
 *
 * A once-a-minute check against the wall clock rather than one long timer, so sleep,
 * hibernation and clock changes cannot make it miss the day. The decision itself is pure
 * (spark/schedule.js); this module only reads and writes `settings.json → sparkShare`,
 * runs spark-share.js, records the outcome in `spark-history.json`, and tells the user.
 *
 * The menu is rebuilt through a listener handed in by menu.js, the same way
 * userscript-menu.js avoids importing menu.js.
 */

const log = require('../diagnostics/logger');
const { SPARK_HISTORY_PATH } = require('../platform/constants');
const { readSettings, writeSettings } = require('../storage/settings');
const { appendHistory } = require('../spark/history');
const { formatSpark, mergeFriends, updateSparks } = require('../spark/panel');
const {
  MAX_ATTEMPTS,
  applyRun,
  beijingDayKey,
  beijingHHMM,
  decide,
  localHHMM,
  normalizeState,
  pendingFriends,
} = require('../spark/schedule');
const { isRunning, notify, runSparkShare } = require('./spark-share');

const TICK_MS = 60 * 1000;

let timer = null;
let startedAt = 0;
let onChange = () => {};

function setSparkChangeListener(listener) {
  onChange = typeof listener === 'function' ? listener : () => {};
}

function changed() {
  try { onChange(); } catch (error) { log.warn('续火花：刷新菜单失败', { error: String(error && error.message || error) }); }
}

function readState() {
  return normalizeState(readSettings().sparkShare);
}

function writeState(state) {
  return writeSettings({ ...readSettings(), sparkShare: state });
}

/** Apply a change to the stored state and refresh the menu. */
function updateState(change) {
  const next = change(readState());
  writeState(next);
  changed();
  return next;
}

const names = (list) => list.map((r) => r.name).join('、');

function summarize(result) {
  const by = (status) => (result.results || []).filter((r) => r.status === status);
  const parts = [];
  if (by('sent').length) parts.push(`已分享给 ${names(by('sent'))}`);
  if (by('manual').length) parts.push(`${names(by('manual'))} 今天已经发过，跳过`);
  if (by('dry').length) parts.push(`试运行：找到了 ${names(by('dry'))}（没有点分享）`);
  if (by('failed').length) parts.push(`${names(by('failed'))} 失败`);
  if (result.error && !by('failed').length) parts.push(result.error);
  return parts.join('；') || '没有需要发送的好友';
}

/**
 * Run now.
 * @param {'send'|'dry'|'sync'} mode
 * @param {{ scheduled?: boolean, catchUp?: boolean }} [context]
 */
async function runSparkNow(mode, { scheduled = false, catchUp = false } = {}) {
  if (isRunning()) {
    if (!scheduled) notify('上一轮还在进行，请稍后再试');
    return null;
  }
  const day = beijingDayKey(Date.now());

  if (mode === 'sync') {
    changed();
    const result = await runSparkShare({ mode: 'sync' });
    if (result.ok) {
      const state = updateState((s) => ({ ...s, friends: mergeFriends(s.friends, result.friends) }));
      notify(`同步到 ${result.friends.length} 个火花好友，在「续火花 → 好友」里勾选要发的人`);
      log.info('续火花：同步好友', { count: result.friends.length, selected: state.friends.filter((f) => f.selected).length });
    } else {
      notify(`同步失败：${result.error}`);
      changed();
    }
    return result;
  }

  let state = readState();
  if (mode === 'send' && !scheduled && state.today && state.today.day === day) {
    // Pressing 立即执行一次 is the user taking over: lift today's captcha pause and retry cap.
    state = { ...state, today: { ...state.today, blocked: false, attempts: 0, nextAt: 0 } };
    writeState(state);
  }
  const targets = mode === 'dry' ? state.friends.filter((f) => f.selected) : pendingFriends(state, day);
  if (!targets.length) {
    if (!scheduled) notify(state.friends.some((f) => f.selected) ? '今天勾选的好友都已经发过了' : '还没有勾选好友：先「同步好友列表」，再在「好友」里勾选');
    return null;
  }

  log.info('续火花：开始', { mode, scheduled, catchUp, day, targets: targets.map((t) => t.name) });
  changed();
  const result = await runSparkShare({ mode, targets: targets.map((t) => ({ uid: t.uid, name: t.name })) });
  const now = Date.now();

  state = applyRun(readState(), day, { results: result.results || [], captcha: result.captcha, error: result.error, mode }, now);
  state.friends = updateSparks(state.friends, (result.results || []).filter((r) => r.spark));
  if (mode === 'send') {
    state.last = {
      day,
      at: now,
      ok: result.ok,
      video: result.video || null,
      error: result.error || null,
      results: (result.results || []).map((r) => ({ uid: r.uid, name: r.name, status: r.status, reason: r.reason || null })),
    };
    appendHistory(SPARK_HISTORY_PATH, day, (result.results || []).map((r) => ({
      uid: r.uid,
      name: r.name,
      status: r.status,
      spark: r.spark ? formatSpark(r.spark) : undefined,
      reason: r.reason || undefined,
      video: result.video ? result.video.id : undefined,
    })), now);
  }
  writeState(state);
  changed();

  if (result.captcha) {
    notify('抖音要求验证，今天的自动续火花已暂停。请在弹出的窗口里完成验证，之后可以点「立即执行一次」。');
  } else if (mode === 'send' && !result.ok && state.today && state.today.attempts < MAX_ATTEMPTS) {
    notify(`${summarize(result)}。10 分钟后会重试失败的好友。`);
  } else {
    notify(summarize(result));
  }
  return result;
}

async function tick() {
  if (isRunning()) return;
  let state = readState();
  const now = Date.now();
  const d = decide(state, now, { startedAt });
  if (d.newPlan) {
    state = { ...state, plan: d.plan };
    writeState(state);
    log.info('续火花：今天的计划', { day: d.day, beijing: beijingHHMM(d.plan.at), local: localHHMM(d.plan.at) });
    changed();
  }
  if (d.action !== 'run') return;
  try {
    await runSparkNow('send', { scheduled: true, catchUp: d.catchUp });
  } catch (error) {
    log.error('续火花：执行出错', { error: String((error && error.stack) || error) });
  }
}

/** Re-check soon, e.g. right after the user switched the feature on or changed the window. */
function startSparkCheck() {
  const soon = setTimeout(() => { tick(); }, 500);
  soon.unref?.();
}

function startSparkScheduler() {
  if (timer) return;
  startedAt = Date.now();
  timer = setInterval(() => { tick(); }, TICK_MS);
  timer.unref?.();
  const first = setTimeout(() => { tick(); }, 5000);
  first.unref?.();
}

/** Lines for the menu's status area (disabled items). */
function statusLines(now = Date.now()) {
  const state = readState();
  const day = beijingDayKey(now);
  const lines = [];
  if (isRunning()) lines.push('正在执行…');
  if (!state.enabled) {
    lines.push('每日分享未启用');
  } else {
    const d = decide(state, now, { startedAt, rng: () => 0.5 });
    const today = state.today && state.today.day === day ? state.today : null;
    const selected = state.friends.filter((f) => f.selected).length;
    const doneCount = today ? today.done.filter((uid) => state.friends.some((f) => f.uid === uid && f.selected)).length : 0;
    const prefix = `今天（北京 ${day.slice(5)}）`;
    if (d.action === 'empty') lines.push(`${prefix}还没有勾选好友`);
    else if (d.action === 'done') lines.push(`${prefix}已完成 ${doneCount}/${selected}${today && today.finishedAt ? ` · 北京 ${beijingHHMM(today.finishedAt)}` : ''}`);
    else if (d.action === 'blocked') lines.push(`${prefix}需要验证，已暂停（点「立即执行一次」重试）`);
    else if (d.action === 'gave-up') lines.push(`${prefix}重试 ${MAX_ATTEMPTS} 次仍有失败：${today.lastError || ''}`);
    else if (d.reason === 'retry') lines.push(`${prefix}部分失败，北京 ${beijingHHMM(today.nextAt)} 重试（第 ${today.attempts + 1}/${MAX_ATTEMPTS} 次）`);
    else if (state.plan && state.plan.day === day) lines.push(`${prefix}计划 北京 ${beijingHHMM(state.plan.at)}（本地 ${localHHMM(state.plan.at)}）· ${doneCount}/${selected}`);
    else lines.push(`${prefix}计划生成中`);
  }
  if (state.last) {
    const count = (status) => state.last.results.filter((r) => r.status === status).length;
    lines.push(`上次：${state.last.day.slice(5)} 北京 ${beijingHHMM(state.last.at)} · 发送 ${count('sent')} · 跳过 ${count('manual')} · 失败 ${count('failed')}`);
  }
  return lines;
}

module.exports = { readState, runSparkNow, setSparkChangeListener, startSparkCheck, startSparkScheduler, statusLines, updateState };
