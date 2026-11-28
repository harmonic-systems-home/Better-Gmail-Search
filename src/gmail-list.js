// Reading Gmail's conversation list from the page. Gmail has no public page
// API, so this depends on its markup (checked 2026-11-27):
//   tr.zA                    one conversation row (zE = unread)
//   [data-legacy-thread-id]  the thread id; #all/<id> opens it
//   span[email]              each person shown, with name= and email=
//   span.bog                 subject
//   span.y2                  preview text, with a " - " prefix
//   td.xW span[title]        full date, e.g. "Fri, Nov 20, 2026, 1:11 PM"
//   [aria-label="Older"]     next page; aria-disabled="true" on the last
// Gmail keeps earlier views in the DOM, hidden, so only visible rows count.

/* exported GmailList */
const GmailList = (() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, ms, isStopped = () => false) {
    const end = Date.now() + ms;
    while (Date.now() < end && !isStopped()) {
      const v = fn();
      if (v) return v;
      await sleep(100);
    }
    return null;
  }

  const shown = (e) => e.getClientRects().length > 0;

  const rowEls = () => [...document.querySelectorAll('tr.zA')].filter(shown);

  const rowId = (r) => r?.querySelector('[data-legacy-thread-id]')?.getAttribute('data-legacy-thread-id') || null;

  const firstId = () => rowId(rowEls()[0]);

  function noResults() {
    const main = [...document.querySelectorAll('div[role="main"]')].find(shown);
    return !!main && /No messages matched/i.test(main.textContent);
  }

  function isLastPage() {
    const older = [...document.querySelectorAll('[aria-label="Older"]')].find(shown);
    return !older || older.getAttribute('aria-disabled') === 'true';
  }

  function parseDate(s) {
    if (!s) return 0;
    const t = Date.parse(s.replace(/[  ]/g, ' ').replace(/^\w+, /, ''));
    return Number.isNaN(t) ? 0 : t;
  }

  function readRow(r) {
    const id = rowId(r);
    if (!id) return null;
    const people = new Map();
    for (const s of r.querySelectorAll('span[email]')) {
      const email = s.getAttribute('email') || '';
      const name = (s.getAttribute('name') || s.textContent || '').trim();
      const prev = people.get(email);
      // Gmail shortens names when a row lists several people ("Min.");
      // keep the longest form seen.
      if (prev === undefined || name.length > prev.length) people.set(email, name);
    }
    const dateEl = r.querySelector('td.xW span[title]');
    const dateTitle = dateEl?.getAttribute('title') || '';
    return {
      id,
      people: [...people].map(([email, name]) => ({ name, email })),
      subject: r.querySelector('span.bog')?.textContent?.trim() || '',
      snippet: (r.querySelector('span.y2')?.textContent || '').replace(/^\s*-\s*/, '').trim(),
      dateTitle,
      dateText: dateEl?.textContent?.trim() || '',
      time: parseDate(dateTitle),
      unread: r.classList.contains('zE'),
    };
  }

  const readPage = () => rowEls().map(readRow).filter(Boolean);

  return { waitFor, rowEls, firstId, noResults, isLastPage, readPage };
})();
