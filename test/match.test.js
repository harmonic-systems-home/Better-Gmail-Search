// npm test
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/match.js');

const row = () => ({
  people: [{ name: 'Don Smith', email: 'jsmith@example.com' }, { name: 'Ann', email: 'annlee@example.org' }],
  subject: 'Fwd: Your stay is confirmed',
  snippet: 'Reservation details for Café Harbor View, near London',
});
const hit = (q) => M.matches(row(), M.parse(q));

test('a fragment inside an address matches', () => {
  assert.ok(hit('smith'));
  assert.ok(hit('mple.c'));
});
test('AND is the default, and explicit AND works too', () => {
  assert.ok(hit('SMITH harbor'));
  assert.ok(!hit('smith hawaii'));
  assert.ok(hit('smith AND harbor'));
  assert.ok(!hit('smith AND hawaii'));
});
test('OR', () => {
  assert.ok(hit('hawaii OR harbor'));
  assert.ok(!hit('hawaii OR fiji'));
  assert.ok(hit('fiji smith OR harbor')); // (fiji AND smith) OR harbor
});
test('NOT and -word', () => {
  assert.ok(!hit('-smith'));
  assert.ok(hit('-hawaii'));
  assert.ok(!hit('harbor NOT smith'));
  assert.ok(hit('harbor NOT hawaii'));
  assert.ok(!hit('harbor -"harbor view"'));
  assert.ok(hit('e-mail OR smith'), 'a hyphen inside a word is part of the word');
});
test('quotes mean whole words and exact phrases', () => {
  assert.ok(hit('don'));
  assert.ok(hit('"don"'));
  assert.ok(!hit('"ondo"'), 'London does not count as a whole word "ondo"');
  assert.ok(hit('ondo'));
  assert.ok(hit('"harbor view"'));
  assert.ok(!hit('"view harbor"'));
  assert.ok(hit('"cafe harbor"'));
});
test('parentheses group', () => {
  assert.ok(hit('(hawaii OR harbor) smith'));
  assert.ok(!hit('(hawaii OR fiji) smith'));
  assert.ok(!hit('-(hawaii OR harbor)'));
});
test('unfinished input never fails', () => {
  for (const q of ['smith OR', 'OR', '"harb', '(smith', 'smith)', '-', 'NOT', '()', '""', 'AND AND', '(OR)']) {
    assert.doesNotThrow(() => M.parse(q), q);
  }
  assert.ok(hit('smith OR'));
  assert.ok(!hit('"harb'), 'an open quote is a whole word in progress');
  assert.ok(hit('(smith'));
  assert.ok(M.parse('').empty && M.parse('  ').empty && M.parse('OR').empty && M.parse('-').empty);
});
test('accents are ignored both ways', () => {
  assert.ok(hit('cafe'));
  assert.ok(hit('café'));
});
test('highlights skip negated terms and merge overlaps', () => {
  assert.deepStrictEqual(M.ranges('jsmith@example.com', M.parse('smith')), [[1, 6]]);
  assert.deepStrictEqual(M.ranges('Café Harbor', M.parse('cafe')), [[0, 4]]);
  assert.deepStrictEqual(M.ranges('abcdef', M.parse('bcd cde')), [[1, 5]]);
  assert.deepStrictEqual(M.ranges('Harbor London', M.parse('harbor -london')), [[0, 6]]);
  assert.deepStrictEqual(M.ranges('Don London', M.parse('"don"')), [[0, 3]]);
});
