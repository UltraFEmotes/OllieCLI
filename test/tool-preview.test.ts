import { test } from 'node:test';
import assert from 'node:assert/strict';
import { partialField, toolBody, toolPhase } from '../src/tool-preview.js';

test('streaming tool arguments show the target and partial content before the JSON is complete', () => {
  const args = '{"path":"src/app.ts","content":"line one\\nconst q = \\"hi';
  assert.equal(toolPhase('write_file', args), 'Writing src/app.ts');
  assert.equal(toolBody('write_file', args), 'line one\nconst q = "hi');
  assert.equal(toolPhase('write_file', '{"pa'), 'Writing');
  assert.equal(toolPhase('run_command', '{"command":"npm   test'), 'Preparing command npm test');
  assert.equal(partialField('{"content":"tab\\tend\\', 'content'), 'tab\tend');
  assert.equal(partialField('{"content":"snow \\u26', 'content'), 'snow ');
  assert.equal(toolPhase('list_files', '{}'), 'Listing .');
});
