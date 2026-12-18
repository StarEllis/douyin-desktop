'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { appendHistory, readHistory } = require('../app/spark/history');

function tempFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spark-history-'));
  return { dir, file: path.join(dir, 'spark-history.json') };
}

test('one entry per friend per day: a later run replaces the earlier outcome', (t) => {
  const { dir, file } = tempFile();
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* teardown only */ } });
  appendHistory(file, '2026-12-18', [{ uid: '1', name: 'a', status: 'failed', reason: 'timeout' }, { uid: '2', name: 'b', status: 'sent' }], 1);
  appendHistory(file, '2026-12-18', [{ uid: '1', name: 'a', status: 'sent' }], 2);
  const entries = readHistory(file);
  assert.deepEqual(entries.map((e) => [e.uid, e.status]).sort(), [['1', 'sent'], ['2', 'sent']]);
});

test('entries older than the retention are dropped', (t) => {
  const { dir, file } = tempFile();
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* teardown only */ } });
  appendHistory(file, '2026-10-01', [{ uid: '1', name: 'a', status: 'sent' }], 1);
  appendHistory(file, '2026-12-18', [{ uid: '1', name: 'a', status: 'sent' }], 2, 60);
  assert.deepEqual(readHistory(file).map((e) => e.day), ['2026-12-18']);
});

test('a missing or corrupt file reads as empty', (t) => {
  const { dir, file } = tempFile();
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* teardown only */ } });
  assert.deepEqual(readHistory(file), []);
  fs.writeFileSync(file, '{not json');
  assert.deepEqual(readHistory(file), []);
});
