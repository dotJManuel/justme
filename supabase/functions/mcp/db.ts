// La función entra a la base con su propia cuenta (el "agente"), no con service_role ni con el token de quien llama.
// Su rol solo puede lo que usan las herramientas (ver supabase/29_mcp_oauth.sql).
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export function createAgentDb(url: string, apiKey: string, email: string, password: string): SupabaseClient {
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const login = createClient(url, apiKey, options);
  let session: { token: string; expiresAt: number } | undefined;
  let pending: Promise<string> | undefined;

  const signIn = async () => {
    const { data, error } = await login.auth.signInWithPassword({ email, password });
    if (error || !data.session) throw new Error(`El agente del MCP no pudo entrar: ${error?.message}`);
    session = { token: data.session.access_token, expiresAt: data.session.expires_at ?? 0 };
    return session.token;
  };

  return createClient(url, apiKey, {
    accessToken: () => {
      // Con un minuto de margen se pide otro; las llamadas simultáneas comparten el mismo inicio de sesión.
      if (session && session.expiresAt - 60 > Date.now() / 1000) return Promise.resolve(session.token);
      return (pending ??= signIn().finally(() => (pending = undefined)));
    },
  });
}
