import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { defaultConfig } from '../src/store.js';

export async function mockApi(handler: (request: IncomingMessage, response: ServerResponse, body: any) => void | Promise<void>) {
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    try { await handler(request, response, body ? JSON.parse(body) : undefined); }
    catch (error) { response.writeHead(500); response.end(String(error)); }
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const config = structuredClone(defaultConfig);
  config.connection.model = 'test-model';
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const previous = process.env.OLLIECHAT_API_URL;
  process.env.OLLIECHAT_API_URL = baseUrl;
  return { config, baseUrl, close: async () => {
    if (previous === undefined) delete process.env.OLLIECHAT_API_URL; else process.env.OLLIECHAT_API_URL = previous;
    server.closeAllConnections(); server.close(); await once(server, 'close');
  } };
}

export function stream(response: ServerResponse, chunks: Record<string, unknown>[]) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\r\n\r\n`);
  response.end('data: [DONE]\r\n\r\n');
}

export const delta = (value: Record<string, unknown>, finish: string | null = null) => ({ choices: [{ delta: value, finish_reason: finish }] });

// Generous enough for a loaded machine running every test file in parallel.
export async function eventually(check: () => boolean | Promise<boolean>, timeout = 8000) {
  const end = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() > end) throw new Error('Timed out waiting for UI state.');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
