'use strict';

// The streak day turns over at Beijing midnight, and the machine this runs on is on US
// Eastern - so every "today" here must be the Beijing date, whatever the local clock says.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MAX_ATTEMPTS,
  RETRY_DELAY_MS,
  STARTUP_GRACE_MS,
  applyRun,
  beijingDayKey,
  beijingDayStart,
  decide,
  normalizeState,
  planFor,
  windowLabel,
} = require('../app/spark/schedule');

const at = (iso) => Date.parse(iso);
const fixed = (value) => () => value;

test('the Beijing day turns over at 16:00 UTC, i.e. 11:00 in New York in winter', () => {
  // 10:59 EST = 15:59 UTC = 23:59 Beijing, still the 18th there.
  assert.equal(beijingDayKey(at('2026-12-18T15:59:00Z')), '2026-12-18');
  // 11:00 EST = 16:00 UTC = 00:00 Beijing on the 19th.
  assert.equal(beijingDayKey(at('2026-12-18T16:00:00Z')), '2026-12-19');
  assert.equal(beijingDayStart(at('2026-12-18T15:59:00Z')), at('2026-12-17T16:00:00Z'));
});

test('a plan lands inside its window, in Beijing time', () => {
  const plan = planFor('2026-12-19', '09-12', fixed(0));
  assert.equal(plan.at, at('2026-12-19T01:00:00Z')); // 09:00 Beijing
  const late = planFor('2026-12-19', '09-12', fixed(0.9999));
  assert.ok(late.at < at('2026-12-19T04:00:00Z')); // before 12:00 Beijing
  assert.equal(planFor('2026-12-19', 'nonsense', fixed(0)).window, '09-12');
});

test('window labels show the local times alongside, when they differ', () => {
  const tz = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    assert.equal(windowLabel('09-12', at('2026-12-18T12:00:00Z')), '北京 09:00–12:00（本地 20:00–23:00）');
    process.env.TZ = 'Asia/Shanghai';
    assert.equal(windowLabel('09-12', at('2026-12-18T12:00:00Z')), '北京 09:00–12:00');
  } finally {
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});

const friends = [{ uid: '1', name: 'a', selected: true }, { uid: '2', name: 'b', selected: true }, { uid: '3', name: 'c', selected: false }];
const base = (over = {}) => normalizeState({ enabled: true, window: '09-12', friends, ...over });

test('a new Beijing day gets one plan, and a restart does not re-roll it', () => {
  const now = at('2026-12-19T00:30:00Z'); // 08:30 Beijing on the 19th
  const first = decide(base(), now, { rng: fixed(0.5) });
  assert.equal(first.newPlan, true);
  assert.equal(first.action, 'wait');
  const again = decide(base({ plan: first.plan }), now, { rng: fixed(0) });
  assert.equal(again.newPlan, false);
  assert.equal(again.plan.at, first.plan.at);
});

test('past the plan it runs; long past it is a catch-up, held back during startup', () => {
  const plan = planFor('2026-12-19', '09-12', fixed(0)); // 09:00 Beijing
  const now = at('2026-12-19T06:00:00Z'); // 14:00 Beijing: the app was not open at 09:00
  assert.deepEqual(
    (({ action, catchUp }) => ({ action, catchUp }))(decide(base({ plan }), now)),
    { action: 'run', catchUp: true },
  );
  const justStarted = decide(base({ plan }), now, { startedAt: now - 1000 });
  assert.equal(justStarted.action, 'wait');
  assert.equal(justStarted.reason, 'startup');
  assert.equal(decide(base({ plan }), now, { startedAt: now - STARTUP_GRACE_MS }).action, 'run');
});

test('yesterday\'s unfinished run is not carried into today', () => {
  // Opened after Beijing midnight: the 18th is missed, the 19th starts clean.
  const state = base({
    plan: planFor('2026-12-18', '09-12', fixed(0)),
    today: { day: '2026-12-18', done: [], attempts: 3, nextAt: 0, blocked: true },
  });
  const d = decide(state, at('2026-12-19T00:10:00Z'), { rng: fixed(0.5) });
  assert.equal(d.day, '2026-12-19');
  assert.equal(d.newPlan, true);
  assert.equal(d.action, 'wait');
});

test('done when every selected friend is taken care of, manually or by us', () => {
  const plan = planFor('2026-12-19', '09-12', fixed(0));
  const now = at('2026-12-19T03:00:00Z');
  let state = base({ plan });
  state = applyRun(state, '2026-12-19', { results: [{ uid: '1', status: 'sent' }, { uid: '2', status: 'manual' }] }, now);
  assert.equal(decide(state, now + 1000).action, 'done');
});

test('a failed run retries only the rest, after a delay, a limited number of times', () => {
  const plan = planFor('2026-12-19', '09-12', fixed(0));
  let now = at('2026-12-19T03:00:00Z');
  let state = base({ plan });
  state = applyRun(state, '2026-12-19', { results: [{ uid: '1', status: 'sent' }, { uid: '2', status: 'failed' }] }, now);
  assert.deepEqual(state.today.done, ['1']);
  assert.equal(decide(state, now + 1000).action, 'wait');
  assert.equal(decide(state, now + RETRY_DELAY_MS).action, 'run');
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    now += RETRY_DELAY_MS;
    state = applyRun(state, '2026-12-19', { results: [{ uid: '2', status: 'failed' }] }, now);
  }
  assert.equal(decide(state, now + RETRY_DELAY_MS).action, 'gave-up');
});

test('a captcha blocks the rest of the day', () => {
  const plan = planFor('2026-12-19', '09-12', fixed(0));
  const now = at('2026-12-19T03:00:00Z');
  const state = applyRun(base({ plan }), '2026-12-19', { results: [], captcha: true, error: '需要验证' }, now);
  assert.equal(decide(state, now + RETRY_DELAY_MS * 2).action, 'blocked');
});

test('a dry run changes nothing', () => {
  const state = base();
  assert.equal(applyRun(state, '2026-12-19', { results: [{ uid: '1', status: 'dry' }], mode: 'dry' }, 0), state);
});

test('off, or nobody selected, means nothing to do', () => {
  assert.equal(decide(base({ enabled: false }), at('2026-12-19T03:00:00Z')).action, 'off');
  assert.equal(decide(base({ friends: [{ uid: '1', name: 'a', selected: false }] }), at('2026-12-19T03:00:00Z')).action, 'empty');
});

test('a hand-edited or older settings file is normalised, not trusted', () => {
  const s = normalizeState({ enabled: 'yes', window: '25-26', friends: [null, { name: 'no uid' }, { uid: '9', selected: 1 }], plan: { day: 1 } });
  assert.equal(s.enabled, false);
  assert.equal(s.window, '09-12');
  assert.deepEqual(s.friends.map((f) => [f.uid, f.selected]), [['9', false]]);
  assert.equal(s.plan, null);
});
