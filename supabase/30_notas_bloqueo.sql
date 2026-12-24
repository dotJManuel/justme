-- Docs: «Bloquear edición», como «Lock page» de Notion. Un doc bloqueado se lee pero no se cambia (título, contenido ni
-- emoji) desde ningún lado hasta desbloquearlo; sí se puede mover, fijar, ordenar o mandar a la papelera.
-- Ejecutar una vez en Supabase > SQL Editor, después de 28_notas_papelera.sql.
--
-- No confundir con lock_holder/lock_until: eso es «quién está editando ahora» (vence solo); page_locked se queda hasta que
-- se quite.

begin;

alter table public.notes add column page_locked boolean not null default false;

-- El candado se hace cumplir en la tabla, así vale para note_save y para cualquier otra vía (también el conector MCP).
create function public.notes_guard_page_locked()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.page_locked and new.page_locked
     and (new.title is distinct from old.title or new.content is distinct from old.content or new.icon is distinct from old.icon) then
    raise exception 'page_locked';
  end if;
  return new;
end;
$$;

create trigger notes_page_locked before update on public.notes
  for each row execute function public.notes_guard_page_locked();

-- 'ok' | 'missing'.
create function public.note_set_locked(p_id uuid, p_locked boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notes set page_locked = p_locked where id = p_id and user_id = auth.uid() and deleted_at is null;
  return case when found then 'ok' else 'missing' end;
end;
$$;

revoke all on function public.note_set_locked(uuid, boolean) from public, anon;
grant execute on function public.note_set_locked(uuid, boolean) to authenticated;

commit;
