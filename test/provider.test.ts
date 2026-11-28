import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listModels, sseData, streamChat } from '../src/provider.js';
import { mockApi, stream, delta } from './helpers.js';
import { defaultConfig } from '../src/store.js';

test('SSE decoder preserves fragmented UTF-8, CRLF, multiline events and an EOF event', async () => {
  const bytes = Buffer.from(': heartbeat\r\ndata: {"word":\r\ndata: "héllo"}\r\n\r\ndata: [DONE]');
  const body = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  const events = [];
  for await (const event of sseData(body)) events.push(event);
  assert.deepEqual(events, ['{"word":\n"héllo"}', '[DONE]']);
});

test('real HTTP streaming sends no key, the client ID and effort, and receives reasoning and final usage', async t => {
  const api = await mockApi((request, response, body) => {
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers['x-ollie-client-id'], defaultConfig.clientId);
    assert.equal(body.reasoning_effort, 'high');
    assert.equal(body.stream_options.include_usage, true);
    stream(response, [delta({ reasoning_content: 'Consider this.' }), delta({ content: 'Hello' }), delta({}, 'stop'),
      { choices: [], usage: { prompt_tokens: 23, completion_tokens: 17, completion_tokens_details: { reasoning_tokens: 12 }, prompt_tokens_details: { cached_tokens: 4 } } }]);
  });
  t.after(api.close); api.config.effort = 'high';
  const events = [];
  for await (const event of streamChat(api.config, [{ role: 'user', content: 'Hi' }], [], new AbortController().signal)) events.push(event);
  assert.equal(events[0]?.type, 'reasoning');
  assert.deepEqual(events.at(-1), { type: 'usage', usage: { input: 23, output: 17, reasoning: 12, cached: 4, estimated: false } });
});

test('auto effort and disabled usage omit optional API parameters; model list is live', async t => {
  const api = await mockApi((request, response, body) => {
    response.setHeader('content-type', 'application/json');
    if (request.method === 'GET') response.end(JSON.stringify({ data: [{ id: 'z', modality: 'chat', name: 'Zed', tools: true }, { id: 'a' }, { id: 'img', modality: 'image' }, { id: 'vid', modality: 'video' }] }));
    else {
      assert.equal('reasoning_effort' in body, false); assert.equal('stream_options' in body, false);
      response.end(JSON.stringify({ choices: [{ message: { content: 'JSON works' }, finish_reason: 'stop' }] }));
    }
  });
  t.after(api.close); api.config.connection.streamUsage = false;
  const models = await listModels(api.config);
  assert.deepEqual(models.map(item => item.id), ['a', 'z']);
  assert.equal(models[1]?.name, 'Zed');
  const events = [];
  for await (const event of streamChat(api.config, [], [], new AbortController().signal)) events.push(event);
  assert.deepEqual(events[0], { type: 'text', text: 'JSON works' });
});

test('unexpected EOF is an error after preserving partial text', async t => {
  const api = await mockApi((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end(`data: ${JSON.stringify(delta({ content: 'partial' }))}\n\n`);
  }); t.after(api.close);
  const events: string[] = [];
  await assert.rejects(async () => { for await (const event of streamChat(api.config, [], [], new AbortController().signal)) events.push(event.type); }, /ended unexpectedly/);
  assert.deepEqual(events, ['text']);
});

test('a full queue reports the retry delay', async t => {
  const api = await mockApi((_request, response) => { response.writeHead(429, { 'retry-after': '12' }); response.end('{"error":{"message":"Queue full"}}'); }); t.after(api.close);
  await assert.rejects(() => listModels(api.config), /429: Queue full OllieChat is busy; try again in 12s/);
});
