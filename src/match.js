// Matching. A query is searched in each conversation's names, addresses,
// subject and preview, and its message text once read, ignoring case and
// accents.
//
//   smith            any part of a word: matches jsmith@example.com
//   john harbor      both (AND is the default)
//   john OR ann      either
//   -spam, NOT spam  without it
//   "don"            whole words only: matches Don, not London
//   "harbor view"    that exact phrase, as whole words
//   (a OR b) -c      parentheses group
//
// AND, OR and NOT are operators only in capitals, as in Gmail; NOT binds
// tightest, then AND, then OR. Unfinished input ("a OR", an open quote or
// bracket) never fails: the missing part is ignored.

/* exported FragmentMatch */
const FragmentMatch = (() => {
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function tokenize(query) {
    const out = [];
    const re = /\s*(?:(\()|(\))|(-?)"([^"]*)"?|(\S+?)(?=[\s()"]|$))/gy;
    let m;
    while (re.lastIndex < query.length && (m = re.exec(query))) {
      if (m[1]) out.push({ op: '(' });
      else if (m[2]) out.push({ op: ')' });
      else if (m[4] !== undefined) {
        if (m[3]) out.push({ op: 'NOT' });
        if (m[4].trim()) out.push({ text: m[4], exact: true });
      } else if (m[5] !== undefined) {
        let w = m[5];
        if (w === 'AND' || w === 'OR' || w === 'NOT' || w === '-') { out.push({ op: w === '-' ? 'NOT' : w }); continue; }
        if (w.startsWith('-')) { out.push({ op: 'NOT' }); w = w.slice(1); }
        out.push({ text: w, exact: false });
      } else break;
    }
    return out;
  }

  // A term becomes a regex over folded text. Exact terms need a non-letter,
  // non-digit (or the edge) on each side; spaces in them match any spacing.
  function termRegex(text, exact) {
    const body = fold(text).trim().split(/\s+/).map(escape).join('\\s+');
    return exact ? new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'gu') : new RegExp(body, 'gu');
  }

  /**
   * Parse a query. Returns { empty, test(row), highlights }: highlights are
   * the regexes of the terms that aren't negated, for marking matches.
   */
  function parse(query) {
    const toks = tokenize(query);
    const highlights = [];
    let i = 0;
    const peek = () => toks[i];
    const startsUnary = (t) => t && (t.text !== undefined || t.op === 'NOT' || t.op === '(');
    const all = (ps) => (ps.length ? (ps.length === 1 ? ps[0] : (h) => ps.every((p) => p(h))) : null);
    const any = (ps) => (ps.length ? (ps.length === 1 ? ps[0] : (h) => ps.some((p) => p(h))) : null);

    // Each returns a predicate on the folded haystack, or null for nothing
    // (an empty group, a dangling operator).
    function orExpr(neg) {
      const ps = [andExpr(neg)];
      while (peek()?.op === 'OR') { i++; ps.push(andExpr(neg)); }
      return any(ps.filter(Boolean));
    }
    function andExpr(neg) {
      const ps = [];
      for (;;) {
        if (peek()?.op === 'AND') { i++; continue; }
        if (!startsUnary(peek())) break;
        const p = unary(neg);
        if (p) ps.push(p);
      }
      return all(ps);
    }
    function unary(neg) {
      const t = toks[i++];
      if (t.op === 'NOT') {
        const p = startsUnary(peek()) ? unary(!neg) : null;
        return p && ((h) => !p(h));
      }
      if (t.op === '(') {
        const p = orExpr(neg);
        if (peek()?.op === ')') i++;
        return p;
      }
      const re = termRegex(t.text, t.exact);
      if (!neg) highlights.push(re);
      return (h) => { re.lastIndex = 0; return re.test(h); };
    }

    const ps = [];
    while (i < toks.length) {
      const p = orExpr(false);
      if (p) ps.push(p);
      if (i < toks.length) i++; // a stray ")" or "OR": skip it
    }
    const test = all(ps);
    return {
      empty: !test,
      test: (row) => !!test && test(row._hay || (row._hay = haystack(row))),
      highlights,
    };
  }

  // Folding can change a string's length (combining marks drop), so match
  // on a per-character folded copy to keep offsets.
  function foldKeepingOffsets(s) {
    let out = '';
    const map = [];
    for (let i = 0; i < s.length; i++) {
      const f = fold(s[i]);
      for (let j = 0; j < f.length; j++) map.push(i);
      out += f;
    }
    return { out, map };
  }

  // Fields are joined by newlines; a phrase's spaces match \s+, which
  // includes newlines, but words from two fields rarely form a phrase.
  function haystack(row) {
    return fold(
      [...row.people.flatMap((p) => [p.name, p.email]), row.subject, row.snippet, row.body || ''].join('\n')
    );
  }

  const matches = (row, q) => q.test(row);

  /** Ranges [start, end) in `text` that a highlight covers, merged. */
  function ranges(text, q) {
    if (!text || !q.highlights.length) return [];
    const { out, map } = foldKeepingOffsets(text);
    const rs = [];
    for (const re of q.highlights) {
      re.lastIndex = 0;
      for (let m; (m = re.exec(out)); ) {
        if (!m[0]) { re.lastIndex++; continue; }
        rs.push([map[m.index], map[m.index + m[0].length - 1] + 1]);
      }
    }
    rs.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of rs) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push(r);
    }
    return merged;
  }

  return { parse, matches, ranges };
})();

if (typeof module !== 'undefined') module.exports = FragmentMatch;
