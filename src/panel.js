// The search panel in the Gmail page. Toolbar button or Alt+Shift+F opens
// it. The first open reads the past N days of conversations, in a
// background tab (scan-tab.js), with a progress bar; results fill in while
// it reads. Later opens top
// up with new mail. "Also search message text" then reads each
// conversation's text (bodies.js), with its own progress bar. Everything
// stays in this tab's memory; reloading Gmail forgets it.

/* global FragmentMatch */
(() => {
  if (window.top !== window) return; // Gmail's own frames, or our scanner iframe
  const MAX_SHOWN = 100;
  const STALE_MS = 3 * 60000;

  const state = {
    days: 30,
    rows: new Map(), // id -> row
    scanning: null, // the port to background.js while a scan runs
    progress: 0,
    scannedAt: 0,
    error: '',
    selected: 0,
    shown: [],
    texts: new Map(), // id -> message text, once read
    bodies: { wanted: false, running: null, done: 0, total: 0, error: '' }, // running: AbortController
  };
  const BODY_PACE_MS = 1000; // at most one conversation a second

  let host, root, els;

  function build() {
    host = document.createElement('div');
    host.id = 'better-gmail-search-host';
    // Keep Gmail's keyboard shortcuts out of the panel ("c" would compose).
    for (const t of ['keydown', 'keypress', 'keyup']) host.addEventListener(t, (e) => e.stopPropagation());
    root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];

    const panel = el('div', 'panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Better search');

    const head = el('div', 'head');
    const input = el('input', 'q');
    input.type = 'search';
    input.placeholder = 'Part of a name, address, subject…';
    input.spellcheck = false;
    input.autocomplete = 'off';
    const days = el('select', 'days');
    for (const d of [7, 30, 90, 365]) {
      const o = el('option');
      o.value = d;
      o.textContent = d === 365 ? 'past year' : `past ${d} days`;
      if (d === state.days) o.selected = true;
      days.append(o);
    }
    const close = el('button', 'close');
    close.type = 'button';
    close.title = 'Close (Esc)';
    close.textContent = '×';
    head.append(input, days, close);

    const bar = el('div', 'bar');
    const fill = el('div', 'fill');
    bar.append(fill);
    const status = el('div', 'status');
    const statusText = el('span');
    const refresh = el('button', 'link');
    refresh.type = 'button';
    refresh.textContent = 'Refresh';
    const bodyBtn = el('button', 'link');
    bodyBtn.type = 'button';
    status.append(statusText, refresh, bodyBtn);
    const list = el('ul', 'list');
    list.setAttribute('role', 'listbox');
    const more = el('div', 'more');

    panel.append(head, bar, status, list, more);
    root.append(panel);
    document.documentElement.append(host);

    els = { panel, input, days, close, bar, fill, statusText, refresh, bodyBtn, list, more };

    let t;
    input.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(() => { state.selected = 0; render(); }, 60);
    });
    input.addEventListener('keydown', onKey);
    days.addEventListener('change', () => {
      state.days = Number(days.value);
      fullScan();
    });
    close.addEventListener('click', hide);
    refresh.addEventListener('click', fullScan);
    bodyBtn.addEventListener('click', () => {
      if (state.bodies.running) { state.bodies.wanted = false; stopBodies(); render(); }
      else readBodies();
    });
  }

  function el(tag, cls) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    return e;
  }

  function onKey(e) {
    if (e.key === 'Escape') { hide(); e.preventDefault(); }
    else if (e.key === 'ArrowDown') { move(1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { move(-1); e.preventDefault(); }
    else if (e.key === 'Enter') {
      const row = state.shown[state.selected];
      if (row) openRow(row, e.metaKey || e.ctrlKey);
      e.preventDefault();
    }
  }

  function move(d) {
    if (!state.shown.length) return;
    state.selected = (state.selected + d + state.shown.length) % state.shown.length;
    [...els.list.children].forEach((li, i) => li.classList.toggle('sel', i === state.selected));
    els.list.children[state.selected]?.scrollIntoView({ block: 'nearest' });
  }

  function openRow(row, newTab) {
    // Open the thread inside the view the user is in (#inbox/<id>, or
    // #label/x/<id>), so Gmail's back arrow returns there rather than to All
    // Mail. Gmail opens any thread this way, even one that isn't in that view.
    // A thread already open (a trailing thread id) is dropped first.
    const view = /^#[a-z]/.test(location.hash) ? location.hash.replace(/\/[A-Za-z0-9]{16,}$/, '') : '#inbox';
    const hash = newTab ? `#all/${row.id}` : `${view}/${row.id}`;
    if (newTab) window.open(location.origin + location.pathname + hash, '_blank');
    else { location.hash = hash; hide(); }
  }

  function isOpen() { return host && !host.hidden; }

  function show() {
    if (!host) build();
    host.hidden = false;
    els.input.focus();
    els.input.select();
    if (!state.scannedAt && !state.scanning) fullScan();
    else if (!state.scanning && Date.now() - state.scannedAt > STALE_MS) topUp();
    render();
  }

  function hide() {
    if (host) host.hidden = true;
  }

  // A scan runs in a background Gmail tab (scan-tab.js) that background.js
  // opens and closes; this tab stays in front. Each page of rows comes back
  // here, and we answer "next" or "stop".
  function runScan({ onRows, stopWhen }) {
    stopScan();
    stopBodies();
    const port = chrome.runtime.connect({ name: 'panel' });
    state.scanning = port;
    state.error = '';
    state.progress = 0;
    const finish = (error) => {
      if (state.scanning !== port) return;
      state.scanning = null;
      if (error) state.error = error;
      else state.scannedAt = Date.now();
      try { port.disconnect(); } catch {}
      if (!error && state.bodies.wanted) readBodies();
      render();
    };
    port.onMessage.addListener((msg) => {
      if (state.scanning !== port) return;
      if (msg.type === 'error') return finish(msg.message);
      if (msg.type !== 'rows') return;
      onRows(msg.rows);
      state.progress = msg.progress;
      if (msg.done) return finish();
      if (stopWhen?.(msg.rows)) return finish();
      port.postMessage({ type: 'next' });
      render();
    });
    port.onDisconnect.addListener(() => finish(state.scanning === port ? 'The scan stopped unexpectedly.' : ''));
    port.postMessage({ type: 'start', days: state.days, base: location.origin + location.pathname });
    render();
  }

  function stopScan() {
    const port = state.scanning;
    state.scanning = null;
    if (port) { try { port.postMessage({ type: 'stop' }); port.disconnect(); } catch {} }
  }

  function fullScan() {
    const fresh = new Map();
    let swapped = false;
    runScan({
      onRows(rows) {
        // Keep showing the old results until the new scan has some.
        if (!swapped) { state.rows = fresh; swapped = true; }
        for (const r of rows) fresh.set(r.id, withText(r));
      },
    });
  }

  // New mail since the last scan: read pages until one brings nothing new.
  function topUp() {
    let fresh;
    runScan({
      onRows(rows) {
        fresh = rows.every((r) => state.rows.get(r.id)?.dateTitle === r.dateTitle);
        for (const r of rows) {
          // A newer message in the conversation: its text needs reading again.
          if (state.rows.get(r.id)?.dateTitle !== r.dateTitle) state.texts.delete(r.id);
          state.rows.set(r.id, withText(r));
        }
      },
      stopWhen: () => fresh,
    });
  }

  function withText(r) {
    const t = state.texts.get(r.id);
    if (t !== undefined) r.body = t;
    return r;
  }

  // Reads the text of every conversation not read yet, newest first, one at
  // a time in a background Gmail tab (bodies.js), at most one a second so
  // it looks like ordinary reading to Google. A conversation that won't open
  // is searched without its text; five in a row stop the run. If the
  // connection drops (Chrome can stop an extension's background worker),
  // it picks up where it was, up to five times without progress.
  function readBodies(resuming = false) {
    const b = state.bodies;
    if (b.running || state.scanning) { b.wanted = true; return; }
    const todo = [...state.rows.values()].filter((r) => !state.texts.has(r.id)).sort((x, y) => y.time - x.time);
    b.wanted = true;
    b.error = '';
    if (!resuming) { b.skipped = 0; b.restarts = 0; }
    b.total = state.rows.size;
    b.done = b.total - todo.length;
    b.doneAtStart = b.done;
    b.startedAt = Date.now();
    if (!todo.length) { render(); return; }
    const port = chrome.runtime.connect({ name: 'panel' });
    b.running = port;
    let next = 0;
    let failedInARow = 0;
    let sentAt = 0;
    const finish = (error) => {
      if (b.running !== port) return;
      b.running = null;
      if (error) { b.error = error; b.wanted = false; }
      try { port.postMessage({ type: 'stop' }); port.disconnect(); } catch {}
      render();
    };
    const ask = () => {
      if (b.running !== port) return;
      if (next >= todo.length) return finish();
      const id = todo[next++].id;
      setTimeout(() => {
        if (b.running !== port) return;
        sentAt = Date.now();
        port.postMessage({ type: 'read', id });
      }, Math.max(0, sentAt + BODY_PACE_MS - Date.now()));
    };
    port.onMessage.addListener((msg) => {
      if (b.running !== port) return;
      if (msg.type === 'error') return finish(msg.message);
      if (msg.type === 'ready') return ask();
      if (msg.type !== 'text') return;
      if (msg.text == null) {
        b.skipped++;
        if (++failedInARow >= 5) return finish('Gmail stopped opening conversations.');
      } else failedInARow = 0;
      b.restarts = 0;
      const t = msg.text || '';
      state.texts.set(msg.id, t);
      const r = state.rows.get(msg.id);
      if (r) { r.body = t; r._hay = null; }
      b.done++;
      soon();
      ask();
    });
    port.onDisconnect.addListener(() => {
      if (b.running !== port) return;
      b.running = null;
      if (++b.restarts > 5) return finish('The reading kept stopping.');
      setTimeout(() => { if (b.wanted && !b.running) readBodies(true); }, 2000);
    });
    port.postMessage({ type: 'start', mode: 'bodies', days: state.days, base: location.origin + location.pathname });
    render();
  }

  function stopBodies() {
    const port = state.bodies.running;
    state.bodies.running = null;
    if (port) { try { port.postMessage({ type: 'stop' }); port.disconnect(); } catch {} }
  }

  // Re-render at most a few times a second while text arrives.
  let soonTimer = 0;
  function soon() {
    if (!soonTimer) soonTimer = setTimeout(() => { soonTimer = 0; render(); }, 300);
  }

  function render() {
    if (!els || !isOpen()) return;
    const scanning = !!state.scanning;
    const b = state.bodies;
    const reading = !!b.running;
    const bodyShare = b.total ? b.done / b.total : 0;
    els.bar.hidden = !scanning && !reading;
    els.fill.style.width = `${Math.round((scanning ? state.progress : bodyShare) * 100)}%`;
    els.refresh.hidden = scanning || reading;
    const textsRead = [...state.rows.keys()].filter((id) => state.texts.has(id)).length;
    const allRead = state.rows.size > 0 && textsRead === state.rows.size;
    els.bodyBtn.hidden = scanning || (!reading && allRead);
    els.bodyBtn.textContent = reading ? 'Stop' : textsRead ? 'Read the rest of the message text' : 'Also search message text (slow)';

    const n = state.rows.size.toLocaleString();
    const span = state.days === 365 ? 'the past year' : `the past ${state.days} days`;
    if (state.error) els.statusText.textContent = `${state.error} `;
    else if (scanning) els.statusText.textContent = `Reading Gmail… ${n} conversations so far (${Math.round(state.progress * 100)}%)`;
    else if (reading) {
      const fresh = b.done - b.doneAtStart;
      const left = fresh >= 10 ? ((Date.now() - b.startedAt) / fresh) * (b.total - b.done) : (b.total - b.done) * 1500;
      const mins = Math.round(left / 60000);
      els.statusText.textContent = `Reading message text… ${b.done.toLocaleString()} of ${b.total.toLocaleString()}, `
        + `${mins < 1 ? 'under a minute' : mins === 1 ? 'about a minute' : `about ${mins} minutes`} left. You can keep searching. `;
    }
    else {
      const text = b.error ? `Message text stopped: ${b.error} `
        : allRead ? `Message text included${b.skipped ? ` (${b.skipped.toLocaleString()} wouldn't open)` : ''}. `
        : textsRead ? `Message text read for ${textsRead.toLocaleString()}. ` : '';
      els.statusText.textContent = `${n} conversations from ${span}, read ${ago(state.scannedAt)}. ${text}`;
    }

    const ts = FragmentMatch.parse(els.input.value);
    const all = !ts.empty
      ? [...state.rows.values()].filter((r) => FragmentMatch.matches(r, ts)).sort((a, b) => b.time - a.time)
      : [];
    state.shown = all.slice(0, MAX_SHOWN);
    if (state.selected >= state.shown.length) state.selected = 0;

    els.list.replaceChildren(...state.shown.map((r, i) => item(r, ts, i)));
    if (ts.empty) els.more.textContent = 'Any part of a word: "smith" finds jsmith@example.com. Also: OR, -word, "whole word", ( ).';
    else if (!all.length) els.more.textContent = scanning || reading ? 'No matches yet…' : 'No matches.';
    else if (all.length > MAX_SHOWN) els.more.textContent = `Showing the newest ${MAX_SHOWN} of ${all.length.toLocaleString()}. Type more to narrow it.`;
    else els.more.textContent = `${all.length.toLocaleString()} match${all.length === 1 ? '' : 'es'}.`;
  }

  function item(r, ts, i) {
    const li = el('li', i === state.selected ? 'item sel' : 'item');
    li.setAttribute('role', 'option');
    li.title = 'Open (⌘-click: new tab)';
    li.addEventListener('click', (e) => openRow(r, e.metaKey || e.ctrlKey));
    li.addEventListener('mousemove', () => {
      if (state.selected !== i) { state.selected = i; move(0); }
    });

    const top = el('div', 'top');
    const who = el('span', 'who');
    r.people.forEach((p, k) => {
      if (k) who.append(', ');
      who.append(marked(p.name || p.email, ts));
      if (p.name && p.email && p.name !== p.email) {
        const a = el('span', 'addr');
        a.append(' <', marked(p.email, ts), '>');
        who.append(a);
      }
    });
    const date = el('span', 'date');
    date.textContent = r.dateText;
    date.title = r.dateTitle;
    top.append(who, date);

    const subj = el('div', r.unread ? 'subj unread' : 'subj');
    subj.append(marked(r.subject || '(no subject)', ts));
    const snip = el('div', 'snip');
    // A match found only in the message text: show the text around it.
    const inBody = r.body && !FragmentMatch.ranges(r.snippet, ts).length && FragmentMatch.ranges(r.body, ts)[0];
    if (inBody) {
      const from = Math.max(0, inBody[0] - 60);
      const cut = r.body.slice(from, from + 220).replace(/\s+/g, ' ');
      snip.className = 'snip body';
      snip.title = 'Found in the message text';
      snip.append(from ? '…' : '', marked(cut, ts));
    } else {
      snip.append(marked(r.snippet, ts));
    }
    li.append(top, subj, snip);
    return li;
  }

  function marked(text, ts) {
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const [a, b] of FragmentMatch.ranges(text, ts)) {
      if (a > at) frag.append(text.slice(at, a));
      const m = document.createElement('mark');
      m.textContent = text.slice(a, b);
      frag.append(m);
      at = b;
    }
    if (at < text.length) frag.append(text.slice(at));
    return frag;
  }

  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    return m < 1 ? 'just now' : m === 1 ? '1 minute ago' : m < 60 ? `${m} minutes ago` : `${Math.round(m / 60)} h ago`;
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'toggle') (isOpen() ? hide : show)();
    else if (msg?.type === 'open') show();
  });
  chrome.runtime.sendMessage({ type: 'ready' }).catch(() => {});

  // A button just right of Gmail's search box, so the panel can be found
  // without the toolbar icon (which Chrome hides under the puzzle menu until
  // pinned) or the shortcut. Placed by the search box's position, as Gmail's
  // header has no slot for it; re-placed every 2 seconds and on resize.
  function placeButton() {
    const form = [...document.querySelectorAll('form[role="search"]')].find((f) => f.getClientRects().length);
    let b = document.getElementById('better-gmail-search-button');
    if (!form) { if (b) b.hidden = true; return; }
    if (!b) {
      b = document.createElement('button');
      b.id = 'better-gmail-search-button';
      b.type = 'button';
      b.textContent = 'Better search';
      b.title = 'Search recent mail by any part of a word (⌥⇧F)';
      b.addEventListener('click', (e) => { e.preventDefault(); (isOpen() ? hide : show)(); });
      document.documentElement.append(b);
    }
    const r = form.getBoundingClientRect();
    b.hidden = false;
    b.style.cssText = `all:initial;position:fixed;z-index:1000;left:${Math.round(r.right + 12)}px;top:${Math.round(r.top + (r.height - 36) / 2)}px;`
      + 'padding:0 14px;height:36px;border-radius:18px;cursor:pointer;white-space:nowrap;'
      + 'font:500 14px "Google Sans",Roboto,system-ui,sans-serif;background:#c2e7ff;color:#001d35';
  }
  placeButton();
  setInterval(placeButton, 2000);
  addEventListener('resize', placeButton);

  const CSS = `
    :host { all: initial; }
    :host([hidden]) { display: none; }
    .panel {
      --bg: #fff; --fg: #1f1f1f; --dim: #5f6368; --line: #e3e3e3; --hover: #f1f4f9;
      --sel: #e8f0fe; --accent: #0b57d0; --mark: #fde293;
      position: fixed; top: 64px; right: 24px; z-index: 2147483000;
      width: min(560px, calc(100vw - 48px)); max-height: calc(100vh - 96px);
      display: flex; flex-direction: column;
      background: var(--bg); color: var(--fg);
      font: 14px/1.35 "Google Sans", Roboto, system-ui, sans-serif;
      border-radius: 12px; box-shadow: 0 6px 28px rgba(0,0,0,.28); overflow: hidden;
    }
    @media (prefers-color-scheme: dark) {
      .panel { --bg: #202124; --fg: #e8eaed; --dim: #9aa0a6; --line: #3c4043; --hover: #2d2e31;
        --sel: #394457; --accent: #a8c7fa; --mark: #7a6420; }
    }
    .head { display: flex; gap: 8px; align-items: center; padding: 12px 12px 8px; }
    .q { flex: 1; min-width: 0; font: inherit; font-size: 16px; padding: 8px 12px;
      border: 1px solid var(--line); border-radius: 8px; background: var(--bg); color: var(--fg); outline: none; }
    .q:focus { border-color: var(--accent); }
    .days { font: inherit; font-size: 13px; padding: 6px; border: 1px solid var(--line);
      border-radius: 8px; background: var(--bg); color: var(--fg); }
    .close { font: inherit; font-size: 22px; line-height: 1; width: 32px; height: 32px; border: 0;
      border-radius: 16px; background: none; color: var(--dim); cursor: pointer; }
    .close:hover { background: var(--hover); }
    .bar { height: 4px; margin: 0 12px; border-radius: 2px; background: var(--line); overflow: hidden; }
    .bar[hidden] { display: none; }
    .fill { height: 100%; width: 0; background: var(--accent); transition: width .25s; }
    .status { padding: 6px 14px 8px; font-size: 12px; color: var(--dim); border-bottom: 1px solid var(--line); }
    .link { font: inherit; border: 0; padding: 0; background: none; color: var(--accent); cursor: pointer; }
    .link[hidden] { display: none; }
    .list { list-style: none; margin: 0; padding: 4px 0; overflow-y: auto; flex: 1; }
    .item { padding: 8px 14px; cursor: pointer; border-left: 3px solid transparent; }
    .item.sel { background: var(--sel); border-left-color: var(--accent); }
    .top { display: flex; gap: 8px; align-items: baseline; }
    .who { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
    .addr { color: var(--dim); font-weight: 400; }
    .date { flex: none; font-size: 12px; color: var(--dim); }
    .subj, .snip { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .subj.unread { font-weight: 700; }
    .snip { color: var(--dim); font-size: 13px; }
    .snip.body { font-style: italic; }
    .status .link { margin-left: 6px; }
    mark { background: var(--mark); color: inherit; border-radius: 2px; }
    .more { padding: 8px 14px 12px; font-size: 12px; color: var(--dim); border-top: 1px solid var(--line); }
  `;
})();
