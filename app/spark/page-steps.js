'use strict';

/**
 * The page side of the spark share: what runs inside the hidden window.
 *
 * Each step is an ordinary function here, serialised with `toString()` and handed to
 * `webContents.executeJavaScript` - so it must be self-contained: no closures over this
 * module, only its arguments and the helpers `H` built from `SELECTORS`.
 *
 * Every element is found through `SELECTORS`: a list of candidates per element, the
 * `data-e2e` attribute first (Douyin's own test hooks, the most stable thing on the page),
 * then partial class matches. A step reports `via` - which candidate matched - and the
 * main process warns when it was not the first, so a redesign shows up in the log before
 * the feature stops working. Measured on 2026-12-18; when Douyin changes, this table is
 * the one place to edit (tools/inspect/spark-share-probe.js shows what the page has now).
 *
 * Two findings that shape these steps:
 *
 *  - **Never scroll the share panel's friend list.** It is virtualised, and every contact
 *    it renders without an existing conversation gets an empty one created on the spot:
 *    scrolling it end to end on 2026-12-18 left ~76 empty conversations ("刚刚" plus
 *    "对方回复或关注你之前…") at the top of the chat list. Targets are found by user id
 *    among the rows already shown, or through the panel's search box.
 *  - **Never open a conversation.** That marks the friend's messages as read. Everything
 *    the chat page knows - sender, real timestamps, shared video ids - is on the
 *    conversation objects behind the list rows, read through React's fiber.
 */

const SELECTORS = {
  activeVideo: ['[data-e2e="feed-active-video"]'],
  liveSlide: ['[data-e2e="feed-live"]'],
  shareButton: ['[data-e2e="video-player-share"]'],
  videoAuthor: ['[data-e2e="feed-video-nickname"]'],
  videoDesc: ['[data-e2e="video-desc"]'],
  panelSearch: ['input.semi-input[placeholder="搜索"]', 'input[placeholder="搜索"]'],
  conversationItem: ['[data-e2e="conversation-item"]', '.conversationConversationItemwrapper', '[class*="ConversationItemwrapper"]'],
  streakBadge: ['.commonStreakstreakContainer', '[class*="commonStreakstreakContainer"]'],
  streakIcon: ['.commonStreakicon', '[class*="commonStreakicon"]'],
};

/** Helpers available to every step as `H`. Runs in the page. */
function helpers(SEL) {
  const via = {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (name, root = document) => {
    const list = SEL[name] || [];
    for (let i = 0; i < list.length; i++) {
      let el = null;
      try { el = root.querySelector(list[i]); } catch { /* invalid in this engine */ }
      if (el) { via[name] = i; return el; }
    }
    return null;
  };
  const qa = (name, root = document) => {
    const list = SEL[name] || [];
    for (let i = 0; i < list.length; i++) {
      let els = [];
      try { els = [...root.querySelectorAll(list[i])]; } catch { /* invalid in this engine */ }
      if (els.length) { via[name] = i; return els; }
    }
    return [];
  };
  const waitFor = async (fn, timeout = 15000, step = 250) => {
    const end = Date.now() + timeout;
    for (;;) {
      let v = null;
      try { v = fn(); } catch { /* not there yet */ }
      if (v) return v;
      if (Date.now() > end) return null;
      await sleep(step);
    }
  };
  const inView = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight;
  };
  const scrollParent = (el) => {
    let c = el && el.parentElement;
    while (c && c !== document.body) {
      const s = getComputedStyle(c);
      if ((s.overflowY === 'auto' || s.overflowY === 'scroll') && c.scrollHeight > c.clientHeight + 5) return c;
      c = c.parentElement;
    }
    return null;
  };
  // React ignores a plain `input.value = x`: set it through the native setter and reset the
  // value tracker, then fire `input`, so the component sees a change.
  const setInputValue = (input, value) => {
    input.focus();
    const prev = input.value;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    if (input._valueTracker) input._valueTracker.setValue(prev);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const fiberProp = (el, prop, depth = 6) => {
    const key = el && Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    let f = key ? el[key] : null;
    for (let i = 0; f && i < depth; i++, f = f.return) {
      const p = f.memoizedProps;
      if (p && p[prop]) return p[prop];
    }
    return null;
  };
  const badge = (root) => {
    const b = q('streakBadge', root);
    if (!b) return null;
    const icon = q('streakIcon', b);
    return { text: (b.textContent || '').trim(), icon: icon ? icon.getAttribute('src') : null };
  };
  // The share panel: the smallest element that holds both the "分享给朋友" heading and the
  // search box. Found from the heading's text because its classes are all hashed.
  const sharePanel = () => {
    const heading = [...document.querySelectorAll('div, span')].find((e) => e.childElementCount === 0 && (e.textContent || '').trim() === '分享给朋友');
    let root = heading;
    while (root && !(q('panelSearch', root) && /复制链接/.test(root.textContent || ''))) root = root.parentElement;
    return root && inView(root) ? root : null;
  };
  return { via, sleep, q, qa, waitFor, inView, scrollParent, setInputValue, fiberProp, badge, sharePanel };
}

/**
 * Chat page: find conversations by user id and read what the IM model knows, without
 * opening any of them. With `collectAll`, list every 1:1 conversation that has a streak
 * badge (the friend sync).
 *
 * @param {{ uids: string[], collectAll?: boolean, maxSteps?: number }} args
 */
async function chatScan(H, { uids = [], collectAll = false, maxSteps = 200 }) {
  const t0 = Date.now();
  const first = await H.waitFor(() => H.q('conversationItem'), 20000);
  if (!first) return { ok: false, error: 'chat-list-missing', via: H.via };
  const want = new Set(uids.map(String));
  const found = {};
  const all = {};
  let me = null;
  const readMessage = (m) => {
    let itemId = null;
    try { const c = JSON.parse(m.content); itemId = String(c.itemId || c.item_id || c.create_id || '') || null; } catch { /* not JSON */ }
    return { sender: String(m.sender), at: m.createdAt instanceof Date ? m.createdAt.getTime() : Number(m.createdAt), itemId };
  };
  const scan = () => {
    for (const el of H.qa('conversationItem')) {
      const c = H.fiberProp(el, 'conversation');
      if (!c) continue;
      const id = String(c.id || '');
      if (!/^0:1:/.test(id)) continue; // groups and other kinds
      if (!me) me = id.split(':')[2];
      const uid = String(c.toParticipantUserId || id.split(':')[3] || '');
      const name = (el.innerText || '').split('\n')[0].trim();
      const b = H.badge(el);
      if (collectAll && b && !all[uid]) all[uid] = { uid, name, badge: b };
      if (want.has(uid) && !found[uid]) {
        let messages = [];
        try { messages = (c.getMessageList() || []).map(readMessage); } catch { /* model changed */ }
        const last = c.lastMessage && c.lastMessage.createdAt;
        found[uid] = { uid, name, badge: b, messages, lastAt: last instanceof Date ? last.getTime() : null };
      }
    }
  };
  scan();
  const box = H.scrollParent(first);
  let steps = 0;
  if (box) {
    const origin = box.scrollTop;
    let stuck = 0;
    let last = -1;
    // The list loads more conversations as it nears the bottom, and while that request is in
    // flight the scroll position does not move - so "stuck" has to last ~3 s, not one tick.
    while ((collectAll || Object.keys(found).length < want.size) && stuck < 12 && steps < maxSteps) {
      box.scrollTop += 600;
      steps++;
      await H.sleep(250);
      scan();
      if (box.scrollTop === last) stuck++; else stuck = 0;
      last = box.scrollTop;
    }
    box.scrollTop = origin;
  }
  return { ok: true, me, found, all: Object.values(all), steps, ms: Date.now() - t0, via: H.via };
}

/**
 * Feed: move down `advance` videos, then on past anything that is not an ordinary video
 * (live rooms, ads, image posts), and report the one landed on.
 */
async function feedPick(H, { advance = 1, maxSkips = 8 }) {
  const active = () => {
    const el = H.q('activeVideo');
    return el && H.inView(el) ? el : null;
  };
  const describe = () => {
    const el = active();
    if (!el) return { vid: null, live: Boolean(H.q('liveSlide') && H.inView(H.q('liveSlide'))), video: false };
    const text = el.innerText || '';
    return {
      vid: el.getAttribute('data-e2e-vid'),
      video: Boolean(el.querySelector('video')),
      live: false,
      ad: /(^|\n)\s*广告\s*(\n|$)/.test(text),
      author: ((H.q('videoAuthor', el) || {}).textContent || '').trim().slice(0, 40),
      desc: ((H.q('videoDesc', el) || {}).textContent || '').trim().slice(0, 80),
    };
  };
  const next = async () => {
    const before = describe().vid;
    for (const type of ['keydown', 'keyup']) {
      document.body.dispatchEvent(new KeyboardEvent(type, { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40, bubbles: true, cancelable: true }));
    }
    await H.waitFor(() => describe().vid !== before || null, 4000);
    await H.sleep(800);
  };
  if (!await H.waitFor(() => active() || (H.q('liveSlide') && H.inView(H.q('liveSlide'))), 25000)) {
    return { ok: false, error: 'feed-missing', via: H.via };
  }
  await H.sleep(1500);
  for (let i = 0; i < advance; i++) await next();
  let skips = 0;
  let slide = describe();
  while (!(slide.vid && slide.video && !slide.live && !slide.ad) && skips < maxSkips) {
    await next();
    skips++;
    slide = describe();
  }
  return { ok: Boolean(slide.vid && slide.video && !slide.live && !slide.ad), slide, skips, via: H.via };
}

/** Feed: open the share panel of the active video. */
async function openPanel(H) {
  if (H.sharePanel()) return { ok: true, already: true, via: H.via };
  const slide = H.q('activeVideo');
  const button = slide && H.q('shareButton', slide);
  if (!button) return { ok: false, error: 'share-button-missing', via: H.via };
  button.click();
  const panel = await H.waitFor(() => H.sharePanel(), 6000);
  return panel ? { ok: true, via: H.via } : { ok: false, error: 'panel-did-not-open', via: H.via };
}

/**
 * Share panel: find one friend by user id - among the rows already shown, else through the
 * search box - and press its 分享 button (or, for a dry run, just highlight the row).
 */
async function panelShare(H, { uid, name, dry = false }) {
  const panel = H.sharePanel();
  if (!panel) return { ok: false, error: 'panel-missing', via: H.via };
  const selector = `[data-userid="${String(uid).replace(/"/g, '')}"]`;
  let button = panel.querySelector(selector);
  let how = 'list';
  const search = H.q('panelSearch', panel);
  if (!button && search && name) {
    how = 'search';
    H.setInputValue(search, name);
    button = await H.waitFor(() => panel.querySelector(selector), 5000);
  }
  if (!button) {
    if (search && how === 'search') H.setInputValue(search, '');
    return { ok: false, error: 'friend-not-in-panel', how, via: H.via };
  }
  const row = button.parentElement;
  const badge = H.badge(row);
  if (dry) {
    row.style.outline = '2px solid #fe2c55';
    row.scrollIntoView({ block: 'nearest' });
    await H.sleep(1200);
    row.style.outline = '';
    if (search && how === 'search') H.setInputValue(search, '');
    return { ok: true, dry: true, how, badge, via: H.via };
  }
  const before = (button.textContent || '').trim();
  // On success (measured 2026-12-18) a "分享成功" toast appears and this button turns into
  // "捎句话". Neither is trusted on its own: the chat page confirms by video id afterwards.
  button.click();
  await H.sleep(1500);
  const after = document.contains(button) ? (button.textContent || '').trim() : null;
  const toast = [...document.querySelectorAll('div, span')]
    .filter((e) => e.childElementCount === 0 && H.inView(e))
    .map((e) => (e.textContent || '').trim())
    .find((t) => /分享成功|已分享|发送成功|发送失败|分享失败|操作频繁|稍后再试/.test(t)) || null;
  const stillOpen = Boolean(H.sharePanel());
  if (stillOpen && search && how === 'search') H.setInputValue(search, '');
  return { ok: true, clicked: true, how, badge, before, after, toast, panelOpen: stillOpen, via: H.via };
}

/**
 * Share panel: the rows it shows when it opens - the most recent contacts - with their
 * streak badges. Read only; the list is never scrolled (see the header).
 */
function panelRows(H) {
  const panel = H.sharePanel();
  if (!panel) return { ok: false, error: 'panel-missing', via: H.via };
  const rows = [...panel.querySelectorAll('[data-userid]')].map((button) => {
    const row = button.parentElement;
    const nameEl = row && row.querySelector('span');
    return { uid: button.getAttribute('data-userid'), name: nameEl ? (nameEl.textContent || '').trim() : '', badge: row ? H.badge(row) : null };
  });
  return { ok: true, rows, via: H.via };
}

/** A compact outline of the share panel (or the page), for a failure report. */
function outline(H, { limit = 220 }) {
  const root = H.sharePanel() || document.body;
  const out = [];
  const walk = (el, depth) => {
    if (out.length >= limit || depth > 12) return;
    const e2e = el.getAttribute && el.getAttribute('data-e2e');
    const uid = el.getAttribute && el.getAttribute('data-userid');
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('').slice(0, 30);
    out.push(`${'  '.repeat(depth)}${el.tagName.toLowerCase()}${e2e ? `[e2e=${e2e}]` : ''}${uid ? `[uid=${uid}]` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.split(' ').slice(0, 2).join('.')}` : ''}${own ? ` "${own}"` : ''}`);
    if (el.tagName === 'svg') return;
    for (const c of el.children) walk(c, depth + 1);
  };
  walk(root, 0);
  return { url: location.href, title: document.title, root: root === document.body ? 'body' : 'share-panel', lines: out };
}

const STEPS = { chatScan, feedPick, openPanel, panelRows, panelShare, outline };

/** The expression `executeJavaScript` runs for one step. */
function stepExpression(name, args = {}) {
  const fn = STEPS[name];
  if (!fn) throw new Error(`unknown step: ${name}`);
  return `(async () => { const H = (${helpers.toString()})(${JSON.stringify(SELECTORS)}); `
    + `return await (${fn.toString()})(H, ${JSON.stringify(args)}); })()`;
}

module.exports = { SELECTORS, STEPS, stepExpression };
