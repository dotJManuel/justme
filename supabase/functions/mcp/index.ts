// MCP de JustMe (Streamable HTTP). Uso personal: lo protege un token y todo se hace a nombre de un solo usuario.
// Respuestas: 401 = token incorrecto o función sin configurar.
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createClient } from '@supabase/supabase-js';
import { createServer } from './server.ts';

const TOKEN = Deno.env.get('MCP_TOKEN');
const USER_ID = Deno.env.get('MCP_USER_ID') ?? Deno.env.get('INGEST_USER_ID');
const TIME_ZONE = Deno.env.get('MCP_TIME_ZONE') ?? 'America/Mexico_City';
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

// Un servidor nuevo por petición: no se guarda nada entre llamadas.
const mcp = createMcpHandler(() => createServer({ db, userId: USER_ID!, timeZone: TIME_ZONE }));

Deno.serve((req) => {
  // Sin token de al menos 32 caracteres la función no atiende a nadie.
  if (!USER_ID || !TOKEN || TOKEN.length < 32 || req.headers.get('authorization') !== `Bearer ${TOKEN}`) {
    return new Response(JSON.stringify({ error: 'No autorizado' }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  }
  return mcp.fetch(req);
});
