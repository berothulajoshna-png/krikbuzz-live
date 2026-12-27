import test from 'node:test';
import assert from 'node:assert/strict';
import { inningsOver, nextOver, guessIntent } from '../rules.js';

test('innings ends at 20 overs or 10 wickets', () => {
  assert.ok(inningsOver({ legalBalls: 120, wickets: 2 }));
  assert.ok(inningsOver({ legalBalls: 7, wickets: 10 }));
  assert.ok(!inningsOver({ legalBalls: 119, wickets: 9 }));
});
test('only the next over is open', () => {
  assert.deepEqual(nextOver({ innings: 1, over: 3, legalBalls: 14, wickets: 0 }), { innings: 1, over: 4 });
  assert.deepEqual(nextOver({ innings: 1, over: 20, legalBalls: 120, wickets: 0 }), { innings: 2, over: 1 });
});
test('ask refuses what the data cannot answer', () => {
  assert.equal(guessIntent('who is the top scorer?'), 'top_scorer');
  assert.equal(guessIntent('who will win?'), 'unknown');
});
