# MCP de JustMe

Permite que un asistente (Claude, por ejemplo) consulte y use JustMe.

```
Tú → asistente → esta función → tu base de datos de Supabase
```

## Herramientas

| Tema | Herramienta | Qué hace |
|---|---|---|
| Misiones | `get_missions` | Misiones de hoy, meta, racha y experiencia |
| | `set_missions` | Marca o desmarca misiones de hoy |
| Docs | `search_docs`, `get_doc` | Buscar y leer |
| | `create_doc`, `update_doc` | Crear y editar |
| | `delete_doc` | Manda a la papelera (no puede borrar para siempre) |
| Finanzas: consultas | `get_expense_summary` | Lo que toca pagar este mes |
| | `get_card_cuts` | Cortes de cada tarjeta |
| | `get_loans` | Dinero que te deben, saldos y pagos |
| | `get_family_money` | Dinero con familia |
| | `get_finance_catalogs` | Tarjetas, personas y conceptos |
| | `get_finance_history` | Cambios recientes |
| Finanzas: capturas | `add_expense` | Compra de tarjeta o gasto fijo |
| | `add_loan` | Préstamo |
| | `add_payment` | Pago recibido (se reparte entre préstamos) |
| | `apply_payment` | Aplica un pago que estaba sin asignar |
| | `add_family_movement` | Dinero recibido o dado a la familia |

En finanzas no se puede editar ni borrar: las correcciones se hacen en la app. Tampoco se dan de alta personas ni
tarjetas.

## Estructura

| Archivo | Contenido |
|---|---|
| `index.ts` | Entrada y configuración |
| `auth.ts` | Quién puede entrar (OAuth) |
| `db.ts` | Con qué cuenta se entra a la base |
| `server.ts` | Arma el servidor (completo o de solo lectura) |
| `tools/` | Una parte por tema: `missions.ts`, `docs.ts`, `finances.ts` |
| `shared.ts` | Utilidades de las herramientas |
| `logic.ts` | Copia de cálculos de `web/src/app` (racha y cortes) |
| `markdown.ts` | Markdown a bloques de un doc |
| `../../29_mcp_oauth.sql` | Roles, permisos y hook de los tokens |

Los nombres (archivos, herramientas, parámetros y respuestas) van en inglés; las descripciones y mensajes, en español.

## Seguridad

- **Entrada:** solo OAuth 2.1 con PKCE (Supabase Auth). La función comprueba firma, emisor, vencimiento, que el token
  sea para este MCP (`aud`), que sea de la persona dueña y que la app esté en la lista.
- **El token de la app conectada no sirve para nada más:** su rol de base de datos no tiene permisos.
- **La función no usa `service_role`:** entra con la cuenta "agente", que solo puede lo que usan las herramientas y solo
  sobre tus datos. No puede borrar docs para siempre ni tocar tarjetas o personas.
- **Solo lectura:** una app en `MCP_READ_ONLY_CLIENT_IDS` no ve las herramientas que cambian algo.

Límites de Supabase Auth (beta): no hay *scopes* propios (los permisos van por app), no manda el parámetro `iss` al
autorizar (RFC 9207) y quitar el acceso a una app tarda hasta 1 hora en los tokens ya emitidos (quitarla de la lista de
la función es inmediato). El token de la app aún puede leer tu correo y perfil en `/auth/v1/user`.

## Publicarlo

Desde la carpeta `justme`. `TU-PROYECTO` es el id de tu proyecto (`https://ID.supabase.co`). Haz los pasos en orden:
al llegar al 7, cualquier conexión con el token antiguo deja de funcionar.

1. **SQL:** correr `supabase/29_mcp_oauth.sql` en SQL Editor.
2. **Cuenta del agente:** Authentication > Users > Add user, con un correo que no uses para entrar (por ejemplo
   `mcp-agente@tu-dominio`), una contraseña larga al azar y *Auto confirm*. Guarda la contraseña en tu gestor.
3. **Configuración** (SQL Editor), con tu UID, el UID del agente y tu proyecto:

   ```sql
   insert into private.mcp_config (owner_id, agent_id, resource_url)
   values ('TU-UID', 'UID-DEL-AGENTE', 'https://TU-PROYECTO.supabase.co/functions/v1/mcp');
   ```

4. **Hook:** Authentication > Hooks > Customize Access Token (JWT) Claims, tipo Postgres, función
   `public.mcp_access_token_hook`. Enseguida cierra sesión en JustMe y vuelve a entrar; si falla, desactiva el hook.
5. **App web:** publicarla (trae `/oauth/consent`). En Authentication > URL Configuration, *Site URL* debe ser su
   dirección.
6. **Servidor OAuth:** Authentication > OAuth Server: activar, *Authorization Path* `/oauth/consent`, registro dinámico
   apagado. En OAuth Apps, crear un cliente por cada app y anotar su Client ID:

   | App | Redirect URI | Tipo |
   |---|---|---|
   | Claude Code | `http://localhost:8765/callback` | Public |
   | Claude (web) | `https://claude.ai/api/mcp/auth_callback` | Confidential, `client_secret_post` |
   | Gemini | la que da *Copy redirect URI* | Confidential, `client_secret_post` |

7. **Secretos y función** (PowerShell; la contraseña no queda en el historial):

   ```powershell
   $p = Read-Host "Contraseña del agente"
   ```

   ```powershell
   npx supabase secrets set MCP_AGENT_EMAIL=CORREO-DEL-AGENTE "MCP_AGENT_PASSWORD=$p" MCP_USER_ID=TU-UID "MCP_CLIENT_IDS=ID1,ID2" --project-ref TU-PROYECTO
   ```

   ```powershell
   npx supabase functions deploy mcp --no-verify-jwt --use-api --project-ref TU-PROYECTO
   ```

   `--no-verify-jwt` porque la función revisa el token ella misma. Para una app de solo lectura, pon su ID en
   `MCP_READ_ONLY_CLIENT_IDS` y no en `MCP_CLIENT_IDS`.

8. **Conectar.** En Claude Code, desde PowerShell. Claude Code no encuentra solo los datos de autorización de
   Supabase (los busca en la raíz del dominio y acaba en `/authorize`), así que hay que dárselos con
   `authServerMetadataUrl`. Cambia `ID-DE-CLAUDE-CODE` y `TU-PROYECTO` (dos veces):

   ```powershell
   claude mcp remove justme --scope user
   ```

   ```powershell
   claude --% mcp add-json --scope user justme "{\"type\":\"http\",\"url\":\"https://TU-PROYECTO.supabase.co/functions/v1/mcp\",\"oauth\":{\"clientId\":\"ID-DE-CLAUDE-CODE\",\"callbackPort\":8765,\"authServerMetadataUrl\":\"https://TU-PROYECTO.supabase.co/.well-known/oauth-authorization-server/auth/v1\"}}"
   ```

   ```powershell
   claude mcp login justme
   ```

   En claude.ai y Gemini: agregar el conector con la misma URL y el Client ID y secreto de cada cliente (en claude.ai,
   en las opciones avanzadas). El cliente de claude.ai debe usar `client_secret_post` (envía así el secreto). Si otra app
   falla al pedir el token, revisar ese método en su cliente.

9. **Retirar el token antiguo:** `npx supabase secrets unset MCP_TOKEN --project-ref TU-PROYECTO`.

Para actualizar después basta el comando `functions deploy`. La zona horaria que decide cuál es "hoy" es
`America/Mexico_City`; se cambia con el secreto `MCP_TIME_ZONE`.

## Cuidados

- Una app autorizada puede leer y cambiar tus misiones, docs y finanzas. Autoriza solo las que reconozcas.
- Una herramienta que use una tabla u operación nueva necesita también su permiso en la base (`29_mcp_oauth.sql`).
- Si tienes la app abierta mientras cambias algo desde el asistente, **recárgala**: no se entera sola, y al marcar una
  misión guarda el día completo, así que borraría una marca hecha por fuera.
- Editar un doc no tiene deshacer. No se puede editar uno que está abierto en el editor.
- Si cambian en la app las reglas de racha, cortes, reparto de pagos o la forma de los bloques, cámbialas también aquí.
- Es de una sola persona (`MCP_USER_ID` y `private.mcp_config` deben coincidir).
