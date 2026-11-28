// Reading a conversation's message text in the background tab, through
// Gmail's normal conversation view: open #all/<id>, wait for it to show,
// expand collapsed messages, and read each message's sender, recipients and
// text. That's the same traffic as clicking through mail by hand, and the
// panel paces it at about one conversation a second.
//
// Why not Gmail's print view (?view=pt&th=<id>), which is much faster: on
// 2026-11-27, fetching it ~11 times a second worked for a few hundred
// conversations, then Google answered every print view with "Unusual Usage -
// Account Temporarily Locked".
//
// Markup this depends on (checked 2026-11-27):
//   h2.hP[data-legacy-thread-id]  the open conversation's subject and id
//   div.adn                       one expanded message
//   span.gD[email] / span.g2      its sender / recipients, with name= email=
//   div.a3s                       its text
//   [aria-label="Expand all"]     shown when some messages are collapsed

/* exported GmailThread */
const GmailThread = (() => {
  const shown = (e) => e.getClientRects().length > 0;
  const visible = (sel, root = document) => [...root.querySelectorAll(sel)].filter(shown);

  // Resolves with fn()'s first truthy value, checked whenever the page
  // changes (timers in a background tab can be slowed to once a second or
  // less; page changes aren't), or null after `ms`.
  function when(fn, ms, isStopped = () => false) {
    return new Promise((resolve) => {
      let done = false;
      const obs = new MutationObserver(() => check());
      const timer = setTimeout(() => finish(null), ms);
      const tick = setInterval(() => check(), 250);
      function finish(v) {
        if (done) return;
        done = true;
        obs.disconnect(); clearTimeout(timer); clearInterval(tick);
        resolve(v);
      }
      function check() {
        if (isStopped()) return finish(null);
        const v = fn();
        if (v) finish(v);
      }
      obs.observe(document.documentElement, { childList: true, subtree: true });
      check();
    });
  }

  const person = (s) => {
    const name = s.getAttribute('name') || s.textContent.trim();
    const email = s.getAttribute('email') || '';
    return email && name !== email ? `${name} <${email}>` : name || email;
  };

  function textOfOpenThread() {
    return visible('div.adn')
      .map((m) => {
        const from = m.querySelector('span.gD');
        const to = [...m.querySelectorAll('span.g2')].map(person);
        const body = m.querySelector('div.a3s')?.innerText || '';
        return [from ? person(from) : '', to.length ? `To: ${to.join(', ')}` : '', body]
          .filter(Boolean).join('\n');
      })
      .join('\n\n')
      .slice(0, 100000);
  }

  /** Opens conversation `id` in this tab and returns its text, or null. */
  async function read(id, isStopped) {
    location.hash = `#all/${id}`;
    const open = await when(
      () => visible('h2.hP').some((h) => h.getAttribute('data-legacy-thread-id') === id) && visible('div.adn').length,
      20000, isStopped);
    if (!open) return null;
    const expand = visible('[aria-label="Expand all"]')[0];
    if (expand) {
      const before = visible('div.adn').length;
      for (const type of ['mousedown', 'mouseup', 'click']) expand.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      await when(() => visible('div.adn').length > before, 5000, isStopped);
    }
    return textOfOpenThread();
  }

  return { read, when };
})();
