'use strict';

/**
 * "Have I already messaged this friend today?" - decided from the IM model. Pure.
 *
 * The chat page's conversation objects carry the locally loaded messages, each with the
 * sender's user id and a real `createdAt`. That is used instead of the times the page
 * prints ("昨天 20:15"), which are rendered in the *computer's* time zone and would have to
 * be parsed back and converted to Beijing time. It is also why no conversation is opened:
 * opening one would mark the friend's messages as read.
 *
 * `message.isSelf` is NOT used: measured 2026-12-18, it was false on messages whose sender
 * was the signed-in user (shares sent from the phone). `sender === me` is the test.
 */

/**
 * @param {Array<{sender: string, at: number}>} messages locally loaded, any order
 * @param {{ me: string, dayStart: number, lastAt?: number|null }} ctx
 *   `lastAt` is the conversation's last message time, which is known even when its
 *   messages are not loaded.
 * @returns {'sent'|'not-sent'|'unknown'}
 *   `unknown` when what is loaded does not reach back to the start of today and none of
 *   it is ours - there may be an earlier message of ours that is simply not loaded.
 */
function todayStatus(messages, { me, dayStart, lastAt = null }) {
  if (!me) return 'unknown';
  const list = Array.isArray(messages) ? messages.filter((m) => m && Number.isFinite(m.at)) : [];
  if (list.some((m) => String(m.sender) === String(me) && m.at >= dayStart)) return 'sent';
  if (Number.isFinite(lastAt) && lastAt < dayStart) return 'not-sent';
  if (list.length === 0) return Number.isFinite(lastAt) ? 'unknown' : 'not-sent';
  const oldest = Math.min(...list.map((m) => m.at));
  return oldest < dayStart ? 'not-sent' : 'unknown';
}

/**
 * Did the share land? A message from us carrying the shared video's id, after `since`.
 * @param {Array<{sender: string, at: number, itemId?: string|null}>} messages
 */
function verifyShared(messages, { me, since, itemId }) {
  if (!me || !itemId) return false;
  return (messages || []).some((m) => m && String(m.sender) === String(me)
    && Number.isFinite(m.at) && m.at >= since && String(m.itemId || '') === String(itemId));
}

module.exports = { todayStatus, verifyShared };
