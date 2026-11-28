// Runs in every Gmail tab, but only acts in the background tab that
// background.js opened for a scan. There it reads the search results page by
// page, the same as clicking Gmail's "Older" arrow, and sends each page's
// rows back. The panel answers "next" or "stop" after each page.
//
// Why a separate tab: a hidden iframe of Gmail inside the visible tab loads
// fine, but Gmail in a frame writes its location to the top window, so the
// user's own view would jump to the search (tested 2026-11-27).

/* global GmailList */
(async () => {
  if (window.top !== window) return;
  let job;
  try {
    job = await chrome.runtime.sendMessage({ type: 'am-i-scanner' });
  } catch {
    return;
  }
  if (!job) return;

  const port = chrome.runtime.connect({ name: 'scanner' });
  let stopped = false;
  let answer = null; // resolves with the panel's "next" / "stop"
  port.onMessage.addListener((msg) => {
    if (msg.type === 'stop') stopped = true;
    answer?.(msg.type);
  });
  port.onDisconnect.addListener(() => { stopped = true; answer?.('stop'); });
  const isStopped = () => stopped;
  const send = (msg) => { if (!stopped) port.postMessage(msg); };

  const q = encodeURIComponent(job.query);
  const now = Date.now();
  const span = job.days * 86400000;

  try {
    const first = await GmailList.waitFor(
      () => (GmailList.rowEls().length ? 'rows' : GmailList.noResults() ? 'none' : null),
      60000, isStopped);
    if (stopped) return;
    if (!first) throw new Error("Gmail's list didn't load. Is this account signed in?");
    if (first === 'none') return send({ type: 'rows', rows: [], progress: 1, done: true });

    for (let page = 1; ; page++) {
      const rows = GmailList.readPage();
      const oldest = rows.reduce((t, r) => (r.time && r.time < t ? r.time : t), now);
      const last = GmailList.isLastPage();
      const reply = new Promise((resolve) => { answer = resolve; });
      send({ type: 'rows', rows, page, done: last, progress: last ? 1 : Math.min(0.99, (now - oldest) / span) });
      if (last) return;
      if ((await reply) !== 'next' || stopped) return;
      answer = null;

      const before = GmailList.firstId();
      location.hash = `#search/${q}/p${page + 1}`;
      const moved = await GmailList.waitFor(() => {
        const f = GmailList.firstId();
        return f && f !== before;
      }, 30000, isStopped);
      if (stopped) return;
      if (!moved) throw new Error(`Gmail stopped answering at page ${page + 1}.`);
    }
  } catch (err) {
    send({ type: 'error', message: err.message || String(err) });
  }
})();
