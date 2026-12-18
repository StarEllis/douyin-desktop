'use strict';

// Read from the IM model's real timestamps, so the computer's time zone never enters into
// it. The cases are the ones measured on 2026-12-18 (Beijing day starts 16:00 UTC on the 17th).

const test = require('node:test');
const assert = require('node:assert/strict');

const { todayStatus, verifyShared } = require('../app/spark/chat');

const ME = '64010827520';
const FRIEND = '1437784772979907';
const dayStart = Date.parse('2026-12-17T16:00:00Z');
const at = (iso) => Date.parse(iso);

test('a message of mine since Beijing midnight means already sent today', () => {
  const messages = [
    { sender: FRIEND, at: at('2026-12-17T14:16:16Z') },
    { sender: ME, at: at('2026-12-18T04:22:24Z') }, // a share from the phone, 12:22 Beijing
  ];
  assert.equal(todayStatus(messages, { me: ME, dayStart }), 'sent');
});

test('a message of mine from yesterday (Beijing) does not count, even if it is "today" locally', () => {
  // 17:08 UTC on the 17th... is 01:08 Beijing on the 18th: that one DOES count.
  assert.equal(todayStatus([{ sender: ME, at: at('2026-12-17T17:08:10Z') }], { me: ME, dayStart }), 'sent');
  // 15:30 UTC on the 17th is 10:30 in New York on the 17th and 23:30 Beijing on the 17th.
  const messages = [{ sender: ME, at: at('2026-12-17T15:30:00Z') }, { sender: FRIEND, at: at('2026-12-18T02:00:00Z') }];
  assert.equal(todayStatus(messages, { me: ME, dayStart }), 'not-sent');
});

test('only the friend talked today, and the loaded messages reach back past midnight', () => {
  const messages = [{ sender: FRIEND, at: at('2026-12-17T12:00:00Z') }, { sender: FRIEND, at: at('2026-12-18T05:00:00Z') }];
  assert.equal(todayStatus(messages, { me: ME, dayStart }), 'not-sent');
});

test('a busy day whose loaded messages are all from today, none mine: cannot tell', () => {
  // 潮汕林呆玉 on 2026-12-18: 20 messages loaded, the oldest already from today.
  const messages = Array.from({ length: 20 }, (_, i) => ({ sender: FRIEND, at: at('2026-12-17T20:04:38Z') + i * 60000 }));
  assert.equal(todayStatus(messages, { me: ME, dayStart }), 'unknown');
});

test('nothing loaded: the last message time decides when it can', () => {
  assert.equal(todayStatus([], { me: ME, dayStart, lastAt: at('2026-12-15T00:00:00Z') }), 'not-sent');
  assert.equal(todayStatus([], { me: ME, dayStart, lastAt: at('2026-12-18T01:00:00Z') }), 'unknown');
  assert.equal(todayStatus([], { me: ME, dayStart }), 'not-sent');
  assert.equal(todayStatus([], { me: '', dayStart }), 'unknown');
});

test('a share is confirmed by a message of mine carrying the video id, after the run started', () => {
  const since = at('2026-12-18T07:00:00Z');
  const messages = [
    { sender: ME, at: at('2026-12-18T06:58:34Z'), itemId: '7720343964897579946' }, // before the run
    { sender: FRIEND, at: at('2026-12-18T07:01:00Z'), itemId: '7720137747477957888' }, // theirs
  ];
  assert.equal(verifyShared(messages, { me: ME, since, itemId: '7720137747477957888' }), false);
  messages.push({ sender: ME, at: at('2026-12-18T07:01:05Z'), itemId: '7720137747477957888' });
  assert.equal(verifyShared(messages, { me: ME, since, itemId: '7720137747477957888' }), true);
});
