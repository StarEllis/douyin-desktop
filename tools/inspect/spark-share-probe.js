// Run one step of the spark share (app/spark/page-steps.js) against the running app, and
// print what it returned - the same code the hidden window runs, so a Douyin redesign can
// be diagnosed without sending anything.
//
// Usage:
//   npm start -- --remote-debugging-port=9222      (or the installed exe with that flag)
//   node tools/inspect/spark-share-probe.js --open=https://www.douyin.com/chat
//   node tools/inspect/spark-share-probe.js --step=chatScan --args='{"collectAll":true}'
//   node tools/inspect/spark-share-probe.js --open=https://www.douyin.com/?recommend=1
//   node tools/inspect/spark-share-probe.js --step=feedPick --args='{"advance":0}'
//   node tools/inspect/spark-share-probe.js --step=openPanel
//   node tools/inspect/spark-share-probe.js --step=panelShare --args='{"uid":"…","name":"…","dry":true}'
//   node tools/inspect/spark-share-probe.js --step=outline
//   node tools/inspect/spark-share-probe.js --close
//
// `--open` asks the main window to `window.open` a Douyin URL: the popup gets no preload, so
// it sees the page exactly as the hidden spark window does (no userscript). Steps then run
// in that popup (the newest page whose URL carries `spark-probe=1`).
//
// Read-only except `panelShare` without `"dry":true`, which really shares - do not.
// Never add a step that scrolls the share panel's list: see the header of page-steps.js.
'use strict';

const { stepExpression } = require('../../app/spark/page-steps');

const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
};
const PORT = Number(arg('port', 9222));
const MARK = 'spark-probe=1';

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  };
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const evaluate = async (expression) => {
    const msgId = ++id;
    const res = await new Promise((resolve) => {
      pending.set(msgId, resolve);
      ws.send(JSON.stringify({ id: msgId, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true, userGesture: true } }));
    });
    if (res.result && res.result.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 800));
    return res.result && res.result.result ? res.result.result.value : undefined;
  };
  return { evaluate, close: () => ws.close() };
}

(async () => {
  const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).filter((t) => t.type === 'page');
  const probe = pages.find((p) => p.url.includes(MARK));
  const main = pages.find((p) => !p.url.includes(MARK) && /douyin\.com/.test(p.url));

  const open = arg('open', null);
  if (open) {
    if (probe) {
      const c = await connect(probe);
      const url = new URL(open);
      url.searchParams.set('spark-probe', '1');
      await c.evaluate(`location.href = ${JSON.stringify(url.href)}; true`);
      c.close();
    } else {
      if (!main) throw new Error('no Douyin page to open the probe window from');
      const c = await connect(main);
      const url = new URL(open);
      url.searchParams.set('spark-probe', '1');
      await c.evaluate(`Boolean(window.open(${JSON.stringify(url.href)}, '_blank', 'width=1280,height=860'))`);
      c.close();
    }
    process.stdout.write(`opened ${open} in the probe window\n`);
    return;
  }
  if (!probe) throw new Error('no probe window: run with --open=<douyin url> first');
  const c = await connect(probe);
  if (process.argv.includes('--close')) {
    await c.evaluate('setTimeout(() => window.close(), 50); true');
    c.close();
    process.stdout.write('closed the probe window\n');
    return;
  }
  const step = arg('step', 'outline');
  const args = JSON.parse(arg('args', '{}'));
  const t0 = Date.now();
  const result = await c.evaluate(stepExpression(step, args));
  c.close();
  process.stdout.write(`${JSON.stringify({ step, ms: Date.now() - t0, result }, null, 2)}\n`);
})().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exit(1);
});
