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
| `index.ts` | Entrada y revisión del token |
| `server.ts` | Arma el servidor |
| `tools/` | Una parte por tema: `missions.ts`, `docs.ts`, `finances.ts` |
| `shared.ts` | Utilidades de las herramientas |
| `logic.ts` | Copia de cálculos de `web/src/app` (racha y cortes) |
| `markdown.ts` | Markdown a bloques de un doc |

Los nombres (archivos, herramientas, parámetros y respuestas) van en inglés; las descripciones y mensajes, en español.

## Publicarlo

Comandos de PowerShell, desde la carpeta `justme`. `TU-PROYECTO` es el id de tu proyecto (`https://ID.supabase.co`) y
`TU-UID` la columna *UID* de tu cuenta en Authentication > Users.

Para **actualizar** una función ya publicada basta el paso 4.

1. Entrar a tu cuenta de Supabase:

   ```powershell
   npx supabase login
   ```

2. Crear un token y copiarlo al portapapeles. Guárdalo en tu gestor de contraseñas:

   ```powershell
   $t = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'); Set-Clipboard $t
   ```

3. Guardar los secretos (en la misma ventana, para que `$t` siga existiendo):

   ```powershell
   npx supabase secrets set MCP_TOKEN=$t MCP_USER_ID=TU-UID --project-ref TU-PROYECTO
   ```

4. Desplegar. `--no-verify-jwt` porque no se entra con sesión de la app; la protege el token:

   ```powershell
   npx supabase functions deploy mcp --no-verify-jwt --use-api --project-ref TU-PROYECTO
   ```

5. Conectarlo a Claude Code:

   ```powershell
   claude mcp add --transport http --scope user justme https://TU-PROYECTO.supabase.co/functions/v1/mcp --header "Authorization: Bearer $t"
   ```

En los chats de Claude se agrega como conector personalizado en <https://claude.ai/customize/connectors>, con la misma
dirección y el encabezado `authorization: Bearer TU-TOKEN`.

La zona horaria que decide cuál es "hoy" es `America/Mexico_City`; se cambia con el secreto `MCP_TIME_ZONE`.

## Cuidados

- El token permite leer y cambiar tus misiones, docs y finanzas. Si se filtra, cámbialo (pasos 2, 3 y 5, y vuelve a
  agregar el conector).
- La función usa la llave `service_role`, que se salta RLS: cada consulta nueva debe filtrar por tu usuario.
- Si tienes la app abierta mientras cambias algo desde el asistente, **recárgala**: no se entera sola, y al marcar una
  misión guarda el día completo, así que borraría una marca hecha por fuera.
- Editar un doc no tiene deshacer. No se puede editar uno que está abierto en el editor.
- Si cambian en la app las reglas de racha, cortes, reparto de pagos o la forma de los bloques, cámbialas también aquí.
- Para otros usuarios hace falta OAuth; esta versión no lo tiene.
