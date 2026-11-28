/* global process */
// A minimal stdio MCP server used by the tests.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'fixture', version: '1.0.0' });
server.registerTool('lookup', { description: 'Look up a word', inputSchema: { word: z.string() }, annotations: { readOnlyHint: true } },
  async ({ word }) => ({ content: [{ type: 'text', text: `definition of ${word}` }] }));
server.registerTool('save_note', { description: 'Save a note', inputSchema: { text: z.string() } },
  async ({ text }) => ({ content: [{ type: 'text', text: `saved: ${text}` }] }));
process.stderr.write('fixture server ready\n');
await server.connect(new StdioServerTransport());
