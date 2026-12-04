import { McpServer } from '@modelcontextprotocol/server';
import type { Context } from './shared.ts';
import { registerDocs } from './tools/docs.ts';
import { registerFinances } from './tools/finances.ts';
import { registerMissions } from './tools/missions.ts';

export function createServer(ctx: Context): McpServer {
  const server = new McpServer({ name: 'justme', version: '0.2.0' });
  registerMissions(server, ctx);
  registerDocs(server, ctx);
  registerFinances(server, ctx);
  return server;
}
