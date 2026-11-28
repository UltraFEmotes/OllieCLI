import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripMouseReports, wheelDirection, type MouseEvent } from '../src/ui/mouse.js';

test('mouse reports are removed from typed input; the wheel scrolls and a left press clicks', () => {
  const events: MouseEvent[] = [];
  const text = stripMouseReports('a\x1b[<64;10;5Mb\x1b[<65;10;5M\x1b[<0;3;4M\x1b[<0;3;4mc\x1b[<80;1;1M\x1b[<2;9;9M', event => events.push(event));
  assert.equal(text, 'abc');
  assert.deepEqual(events, [{ kind: 'wheel', direction: -1 }, { kind: 'wheel', direction: 1 }, { kind: 'click', x: 2, y: 3 }, { kind: 'wheel', direction: -1 }]);
  assert.equal(wheelDirection(0), undefined);
});
