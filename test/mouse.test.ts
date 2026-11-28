import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gestures, stripMouseReports, wheelDirection, type MouseEvent } from '../src/ui/mouse.js';
import { orderPoints, selectedText } from '../src/ui/selection.js';

test('mouse reports are removed from typed input and decoded into wheel, press, drag, and release', () => {
  const events: MouseEvent[] = [];
  const text = stripMouseReports('a\x1b[<64;10;5Mb\x1b[<65;10;5M\x1b[<0;3;4M\x1b[<32;6;4M\x1b[<0;6;4mc\x1b[<80;1;1M\x1b[<2;9;9M', event => events.push(event));
  assert.equal(text, 'abc');
  assert.deepEqual(events, [{ kind: 'wheel', direction: -1 }, { kind: 'wheel', direction: 1 }, { kind: 'press', x: 2, y: 3 },
    { kind: 'drag', x: 5, y: 3 }, { kind: 'release', x: 5, y: 3 }, { kind: 'wheel', direction: -1 }]);
  assert.equal(wheelDirection(0), undefined);
});

test('a press and release in place clicks; a drag selects and finishes on release', () => {
  const emitted: unknown[][] = [];
  const handle = gestures((...args) => emitted.push(args));
  handle({ kind: 'press', x: 2, y: 3 }); handle({ kind: 'drag', x: 2, y: 3 }); handle({ kind: 'release', x: 2, y: 3 });
  handle({ kind: 'press', x: 1, y: 1 }); handle({ kind: 'drag', x: 4, y: 2 }); handle({ kind: 'release', x: 5, y: 2 });
  handle({ kind: 'release', x: 9, y: 9 });
  assert.deepEqual(emitted, [['click', 2, 3], ['select', { x: 1, y: 1 }, { x: 4, y: 2 }, false], ['select', { x: 1, y: 1 }, { x: 5, y: 2 }, true]]);
});

test('selected text follows terminal order, drops colour codes, and trims trailing space', () => {
  const lines = ['\x1b[32mhello world\x1b[39m   ', 'second line', 'third'];
  assert.equal(selectedText(lines, { x: 6, y: 0 }, { x: 5, y: 1 }), 'world\nsecond');
  assert.equal(selectedText(lines, { x: 5, y: 1 }, { x: 6, y: 0 }), 'world\nsecond');
  assert.equal(selectedText(lines, { x: 0, y: 2 }, { x: 40, y: 2 }), 'third');
  // Bounded to the conversation column, the panel text on the right of each row is left out.
  assert.equal(selectedText(['chat one   │ PANEL', 'chat two   │ MODE'], { x: 0, y: 0 }, { x: 30, y: 1 }, [0, 10]), 'chat one\nchat two');
  assert.deepEqual(orderPoints({ x: 9, y: 1 }, { x: 0, y: 1 }), [{ x: 0, y: 1 }, { x: 9, y: 1 }]);
});
