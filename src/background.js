// Two jobs:
// 1. Toolbar button / Alt+Shift+F: open the search panel in Gmail.
// 2. Scans: when a panel asks, open Gmail on the search in a background tab
//    (the user's tab stays in front), pass that tab's pages back to the
//    panel, and close the tab when the scan ends.

const GMAIL = 'https://mail.google.com/mail/';
const pending = new Set(); // tabs to open the panel in once their script loads
const jobs = new Map(); // scan tab id -> { panel: Port, scanner: Port|null, mode, query, days }

// Chrome stops this worker when it's idle, or sometimes mid-scan, and
// `jobs` goes with it. The scan tabs' ids are kept in session storage
// (memory only, cleared when Chrome quits) so a restarted worker can close
// any it left behind.
const remember = () => chrome.storage.session.set({ scanTabs: [...jobs.keys()] }).catch(() => {});
chrome.storage.session.get('scanTabs').then(({ scanTabs = [] }) => {
  for (const id of scanTabs) if (!jobs.has(id)) chrome.tabs.remove(id).catch(() => {});
}).catch(() => {});

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.url?.startsWith(GMAIL) && !jobs.has(tab.id)) {
    toggle(tab.id);
    return;
  }
  const [gmail] = (await chrome.tabs.query({ url: GMAIL + '*' })).filter((t) => !jobs.has(t.id));
  if (gmail) {
    await chrome.tabs.update(gmail.id, { active: true });
    await chrome.windows.update(gmail.windowId, { focused: true });
    toggle(gmail.id, true);
  } else {
    const created = await chrome.tabs.create({ url: GMAIL + 'u/0/#inbox' });
    pending.add(created.id);
  }
});

function toggle(tabId, open = false) {
  chrome.tabs.sendMessage(tabId, { type: open ? 'open' : 'toggle' }).catch(() => {
    // The tab predates the extension (installed or reloaded since), so it
    // has no content script yet. Reloading brings it in.
    pending.add(tabId);
    chrome.tabs.reload(tabId);
  });
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tabId = sender.tab?.id;
  if (msg?.type === 'ready' && pending.delete(tabId)) toggle(tabId, true);
  if (msg?.type === 'am-i-scanner') {
    const job = jobs.get(tabId);
    reply(job ? { mode: job.mode, query: job.query, days: job.days } : null);
  }
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'panel') panelPort(port);
  else if (port.name === 'scanner') scannerPort(port);
});

function panelPort(port) {
  let scanTab = null;
  const end = () => {
    if (scanTab == null) return;
    const job = jobs.get(scanTab);
    jobs.delete(scanTab); remember();
    try { job?.scanner?.postMessage({ type: 'stop' }); } catch {}
    chrome.tabs.remove(scanTab).catch(() => {});
    scanTab = null;
  };
  port.onMessage.addListener(async (msg) => {
    if (msg.type === 'start') {
      end();
      const from = port.sender.tab;
      const mode = msg.mode || 'list';
      const query = `newer_than:${msg.days}d`;
      const tab = await chrome.tabs.create({
        url: mode === 'bodies' ? `${msg.base}#all` : `${msg.base}#search/${encodeURIComponent(query)}`,
        active: false,
        windowId: from.windowId,
        index: from.index + 1,
      });
      scanTab = tab.id;
      jobs.set(tab.id, { panel: port, scanner: null, mode, query, days: msg.days, from: from.id, until: Date.now() + 3000 }); remember();
      // Some tab-manager extensions bring new tabs to the front; keep the
      // user's tab there.
      if ((await chrome.tabs.get(tab.id).catch(() => null))?.active) chrome.tabs.update(from.id, { active: true }).catch(() => {});
    } else if (msg.type === 'stop') {
      end();
    } else {
      // "next" for a list scan, "read" for message text.
      jobs.get(scanTab)?.scanner?.postMessage(msg);
    }
  });
  port.onDisconnect.addListener(end);
}

function scannerPort(port) {
  const tabId = port.sender.tab?.id;
  const job = jobs.get(tabId);
  if (!job) { port.disconnect(); return; }
  job.scanner = port;
  port.onMessage.addListener((msg) => {
    try { job.panel.postMessage(msg); } catch {}
    if (msg.done || msg.type === 'error') {
      jobs.delete(tabId); remember();
      chrome.tabs.remove(tabId).catch(() => {});
    }
  });
  port.onDisconnect.addListener(() => {
    if (jobs.get(tabId) === job) {
      jobs.delete(tabId); remember();
      try { job.panel.postMessage({ type: 'error', message: 'The Gmail tab used for reading was closed.' }); } catch {}
    }
  });
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  const job = jobs.get(tabId);
  if (job && Date.now() < job.until) chrome.tabs.update(job.from, { active: true }).catch(() => {});
});

// A scan tab the user closes by hand.
chrome.tabs.onRemoved.addListener((tabId) => {
  const job = jobs.get(tabId);
  if (!job) return;
  jobs.delete(tabId); remember();
  try { job.panel.postMessage({ type: 'error', message: 'The Gmail tab used for reading was closed.' }); } catch {}
});
