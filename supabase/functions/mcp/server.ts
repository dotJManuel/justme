import { McpServer } from '@modelcontextprotocol/server';
import type { Context } from './shared.ts';
import { registerDocs } from './tools/docs.ts';
import { registerFinances } from './tools/finances.ts';
import { registerMissions } from './tools/missions.ts';

/** Con `readOnly` solo se registran las herramientas que declaran no cambiar nada. */
export function createServer(ctx: Context, readOnly = false): McpServer {
  const server = new McpServer({ name: 'justme', version: '0.3.0' });
  if (readOnly) {
    const register = server.registerTool.bind(server) as (...args: unknown[]) => unknown;
    server.registerTool = ((name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: unknown) =>
      config.annotations?.readOnlyHint ? register(name, config, handler) : undefined) as typeof server.registerTool;
  }
  registerMissions(server, ctx);
  registerDocs(server, ctx);
  registerFinances(server, ctx);
  return server;
}
