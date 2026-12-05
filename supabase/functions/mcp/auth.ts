// Autorización del MCP como "resource server" OAuth (especificación MCP, sección Authorization).
// Solo entra un token firmado por Supabase Auth, emitido para este MCP (`aud`), vigente, de la persona dueña y de una
// app que esté en la lista. 401 = token ausente o inválido; 403 = token válido pero sin permiso.
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';

export interface AuthConfig {
  /** Dirección pública de la función: https://ID.supabase.co/functions/v1/mcp. Es también el `aud` exigido. */
  resource: string;
  /** https://ID.supabase.co/auth/v1 */
  issuer: string;
  ownerId: string;
  /** client_id de las apps que pueden leer y escribir. */
  clients: string[];
  /** client_id de las apps que solo pueden consultar. */
  readOnlyClients: string[];
  /** Orígenes de navegador aceptados. Las apps que llaman desde su servidor no mandan `Origin`. */
  origins: string[];
}

export interface Access {
  clientId: string;
  readOnly: boolean;
}

const METADATA = '/.well-known/oauth-protected-resource';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export function createGate(cfg: AuthConfig) {
  const keys = createRemoteJWKSet(new URL(`${cfg.issuer}/.well-known/jwks.json`));
  const challenge = (extra = '') => ({
    'www-authenticate': `Bearer ${extra}resource_metadata="${cfg.resource}${METADATA}"`,
  });

  /** Devuelve quién entra, o la respuesta a dar sin pasar al MCP. */
  return async function gate(req: Request): Promise<Access | Response> {
    // Contra páginas web que intenten usar el servidor desde el navegador (DNS rebinding).
    const origin = req.headers.get('origin');
    if (origin && !cfg.origins.includes(origin)) return json(403, { error: 'Origen no permitido' });

    // Los clientes preguntan aquí, sin sesión, con qué servidor hay que autorizarse (RFC 9728).
    if (req.method === 'GET' && new URL(req.url).pathname.endsWith(METADATA)) {
      return json(200, {
        resource: cfg.resource,
        authorization_servers: [cfg.issuer],
        bearer_methods_supported: ['header'],
      });
    }

    const token = /^Bearer (.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    if (!token) return json(401, { error: 'Falta el token' }, challenge());

    let sub: unknown;
    let clientId: unknown;
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer: cfg.issuer,
        audience: cfg.resource,
        algorithms: ['ES256', 'RS256'],
        requiredClaims: ['exp', 'sub'],
      });
      sub = payload.sub;
      clientId = payload.client_id;
    } catch (e) {
      // Al registro va el motivo y el algoritmo, nunca el token.
      let alg: string | undefined;
      try {
        alg = decodeProtectedHeader(token).alg;
      } catch {
        alg = 'ilegible';
      }
      const { code, claim } = e as { code?: string; claim?: string };
      console.warn('Token rechazado:', code ?? (e as Error).name, claim ?? '', 'alg:', alg);
      return json(401, { error: 'Token no válido' }, challenge('error="invalid_token", '));
    }

    const readOnly = typeof clientId === 'string' && cfg.readOnlyClients.includes(clientId);
    const known = readOnly || (typeof clientId === 'string' && cfg.clients.includes(clientId));
    if (!cfg.ownerId || sub !== cfg.ownerId || !known) return json(403, { error: 'Sin permiso para usar este MCP' });
    return { clientId: clientId as string, readOnly };
  };
}
