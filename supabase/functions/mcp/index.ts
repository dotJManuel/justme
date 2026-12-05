// MCP de JustMe (Streamable HTTP). Uso personal: todo se hace a nombre de una sola persona.
// Quién puede entrar: auth.ts. Con qué permisos toca la base: db.ts.
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createGate } from './auth.ts';
import { createAgentDb } from './db.ts';
import { createServer } from './server.ts';

const env = (name: string) => Deno.env.get(name) ?? '';
const list = (name: string) => env(name).split(',').map((v) => v.trim()).filter(Boolean);

const SUPABASE_URL = env('SUPABASE_URL');
const USER_ID = env('MCP_USER_ID');
const TIME_ZONE = env('MCP_TIME_ZONE') || 'America/Mexico_City';

const gate = createGate({
  resource: `${SUPABASE_URL}/functions/v1/mcp`,
  issuer: `${SUPABASE_URL}/auth/v1`,
  ownerId: USER_ID,
  clients: list('MCP_CLIENT_IDS'),
  readOnlyClients: list('MCP_READ_ONLY_CLIENT_IDS'),
  origins: list('MCP_ALLOWED_ORIGINS'),
});
const db = createAgentDb(SUPABASE_URL, env('SUPABASE_ANON_KEY'), env('MCP_AGENT_EMAIL'), env('MCP_AGENT_PASSWORD'));

// Un servidor nuevo por petición: no se guarda nada entre llamadas.
const server = (readOnly: boolean) =>
  createMcpHandler(() => createServer({ db, userId: USER_ID, timeZone: TIME_ZONE }, readOnly));
const full = server(false);
const restricted = server(true);

Deno.serve(async (req) => {
  const access = await gate(req);
  if (access instanceof Response) return access;
  return (access.readOnly ? restricted : full).fetch(req);
});
