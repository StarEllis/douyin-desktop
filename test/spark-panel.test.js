'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { formatSpark, isShareableSlide, mergeFriends, parseSparkBadge, updateSparks } = require('../app/spark/panel');

const LIT = 'https://p3.douyinpic.com/aweme-client-static-resource/chat_days_normal_3140%403x.png~tplv-obj.image';
const GRAY = 'https://lf3-static.bytednsdoc.com/obj/eden-cn/tp_upfbvk/ljhwZthlaukjlkulzlp/flame_icon/normal/gray_normal.png';

test('the three badge shapes seen on 2026-12-18', () => {
  assert.deepEqual(parseSparkBadge(' 34 ', LIT), { kind: 'lit', days: 34, relight: null });
  assert.deepEqual(parseSparkBadge(' 3 ', GRAY), { kind: 'gray', days: 3, relight: null });
  assert.deepEqual(parseSparkBadge(' 重燃中 1/3 ', GRAY), { kind: 'relight', days: null, relight: { n: 1, of: 3 } });
  assert.equal(parseSparkBadge(null, null).kind, 'none');
  assert.equal(parseSparkBadge('分享', LIT).kind, 'none');
});

test('badges read back as short labels', () => {
  assert.equal(formatSpark(parseSparkBadge('1017', LIT)), '🔥1017');
  assert.equal(formatSpark(parseSparkBadge('309', GRAY)), '灰 309');
  assert.equal(formatSpark(parseSparkBadge('重燃中 2/3', GRAY)), '重燃中 2/3');
  assert.equal(formatSpark(null), '');
});

test('a sync keeps selections by user id, follows renames, and never drops a selected friend', () => {
  const stored = [
    { uid: '1', name: 'old name', selected: true },
    { uid: '2', name: 'b', selected: false },
    { uid: '3', name: 'gone but selected', selected: true },
    { uid: '4', name: 'gone, not selected', selected: false },
  ];
  const synced = [{ uid: '1', name: 'new name' }, { uid: '2', name: 'b' }, { uid: '5', name: 'new friend' }, { uid: '5', name: 'dup' }];
  const merged = mergeFriends(stored, synced);
  assert.deepEqual(merged.map((f) => [f.uid, f.name, f.selected, f.missing]), [
    ['1', 'new name', true, false],
    ['2', 'b', false, false],
    ['5', 'new friend', false, false],
    ['3', 'gone but selected', true, true],
  ]);
});

test('observed sparks update the list without touching selection', () => {
  const spark = parseSparkBadge('35', LIT);
  const out = updateSparks([{ uid: '1', name: 'a', selected: true, spark: null }], [{ uid: '1', spark }, { uid: '9', spark }]);
  assert.deepEqual(out, [{ uid: '1', name: 'a', selected: true, spark, missing: false }]);
});

test('only an ordinary video slide is shared', () => {
  assert.equal(isShareableSlide({ vid: '7720137747477957888', video: true }), true);
  assert.equal(isShareableSlide({ vid: '1', video: true, live: true }), false);
  assert.equal(isShareableSlide({ vid: '1', video: true, ad: true }), false);
  assert.equal(isShareableSlide({ vid: null, video: true }), false);
  assert.equal(isShareableSlide({ vid: '1', video: false }), false);
});
