-- Permisos del MCP con OAuth. Ejecutar una vez en Supabase > SQL Editor (ver functions/mcp/README.md).
--
-- 1. Las apps que entran con OAuth (Claude, Gemini) reciben un token que SOLO sirve para el MCP: su `aud` es la
--    dirección del MCP y su rol de base de datos (`mcp_client`) no tiene ningún permiso.
-- 2. El MCP deja de usar service_role: entra con una cuenta propia (el "agente") cuyo rol (`justme_mcp`) solo puede
--    hacer lo que usan sus herramientas, y solo sobre los datos de una persona.
--
-- La app web y la extensión no cambian. El hook corre en CADA inicio de sesión: después de activarlo, comprueba que
-- puedes cerrar sesión y volver a entrar. Para deshacer: desactivar el hook en Authentication > Hooks.

begin;

create schema if not exists private;

-- Una sola fila. Se llena al final de las instrucciones del README.
create table if not exists private.mcp_config (
  id boolean primary key default true check (id),
  owner_id uuid not null references auth.users (id) on delete cascade,
  agent_id uuid not null references auth.users (id) on delete cascade,
  resource_url text not null,
  check (owner_id <> agent_id)
);

-- Con RLS (Supabase puede activarlo al crear tablas) y solo el hook puede leerla. Sin esta política el hook no ve la
-- fila y los tokens salen sin el `aud` del MCP.
alter table private.mcp_config enable row level security;
drop policy if exists "el hook lee la configuración" on private.mcp_config;
create policy "el hook lee la configuración" on private.mcp_config for select to supabase_auth_admin using (true);

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'mcp_client') then
    create role mcp_client nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'justme_mcp') then
    create role justme_mcp nologin noinherit;
  end if;
end $$;

grant mcp_client, justme_mcp to authenticator;

-- Pone el rol y el `aud` en el token al emitirlo (y al renovarlo).
create or replace function public.mcp_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  claims jsonb := event -> 'claims';
  cfg private.mcp_config;
begin
  select * into cfg from private.mcp_config;
  if claims ? 'client_id' then
    -- Aunque falte la configuración, un token OAuth nunca sale con permisos sobre la base.
    claims := claims || jsonb_build_object('role', 'mcp_client');
    if cfg.resource_url is not null then
      claims := claims || jsonb_build_object('aud', cfg.resource_url);
    end if;
  elsif (event ->> 'user_id')::uuid = cfg.agent_id then
    claims := claims || jsonb_build_object('role', 'justme_mcp', 'mcp_owner', cfg.owner_id);
  end if;
  return jsonb_build_object('claims', claims);
end $$;

revoke execute on function public.mcp_access_token_hook(jsonb) from public, anon, authenticated;
grant execute on function public.mcp_access_token_hook(jsonb) to supabase_auth_admin;
grant usage on schema public, private to supabase_auth_admin;
grant select on private.mcp_config to supabase_auth_admin;

-- Lo que puede hacer el MCP: exactamente lo que usan sus herramientas.
grant usage on schema public to justme_mcp;

-- La regla de "solo los días de hoy" llama a auth.uid(), y el rol nuevo no tiene acceso al esquema auth. Como
-- security definer la regla sigue aplicando igual (también al MCP) sin abrirle ese esquema.
alter function public.days_only_recent() security definer;

grant select on public.habits, public.settings, public.days, public.notes, public.fin_settings, public.fin_cards,
  public.fin_people, public.fin_concepts, public.fin_cuts, public.fin_audit, public.fin_expenses, public.fin_debts,
  public.fin_family to justme_mcp;

grant insert, update on public.days to justme_mcp;
grant insert (user_id, title, content, parent_id, sort_order) on public.notes to justme_mcp;
grant update (title, content, updated_at, deleted_at, pin_order, lock_holder, lock_until) on public.notes to justme_mcp;
grant insert on public.fin_expenses, public.fin_debts, public.fin_family to justme_mcp;
grant update, delete on public.fin_debts to justme_mcp;

-- Y solo sobre las filas de la persona dueña.
do $$
declare
  t text;
begin
  foreach t in array array['habits', 'settings', 'days', 'notes', 'fin_settings', 'fin_cards', 'fin_people',
                           'fin_concepts', 'fin_cuts', 'fin_audit', 'fin_expenses', 'fin_debts', 'fin_family'] loop
    execute format('drop policy if exists "mcp" on public.%I', t);
    execute format(
      'create policy "mcp" on public.%I for all to justme_mcp '
      'using (user_id = ((select auth.jwt()) ->> ''mcp_owner'')::uuid) '
      'with check (user_id = ((select auth.jwt()) ->> ''mcp_owner'')::uuid)', t);
  end loop;
end $$;

commit;

notify pgrst, 'reload config';
