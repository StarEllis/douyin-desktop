'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MEDIA_CACHE_SWITCHES, applyMediaCacheSwitches } = require('../app/platform/media-cache');

test('media cache policy applies stable disk and media cache switches before startup', () => {
  const calls = [];
  const commandLine = { appendSwitch: (...args) => calls.push(args) };

  const policy = applyMediaCacheSwitches(commandLine);

  assert.deepEqual(policy, MEDIA_CACHE_SWITCHES);
  assert.deepEqual(calls, [
    ['disk-cache-size', String(512 * 1024 * 1024)],
    ['media-cache-size', String(256 * 1024 * 1024)],
  ]);
});
