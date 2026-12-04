// Lo que comparten las herramientas. Se usa la llave service_role, que se salta las reglas por usuario (RLS):
// TODA consulta debe filtrar por `userId` (usa `mine`), y el usuario nunca llega como parámetro de una herramienta.
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { dateKey, wallClock } from './logic.ts';

export interface Context {
  db: SupabaseClient;
  userId: string;
  timeZone: string;
}

export const reply = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
export const fail = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

/** Error que se le puede mostrar tal cual al asistente. */
export class UserError extends Error {}

/** Ejecuta una herramienta convirtiendo los `UserError` en respuestas de error. */
export async function guard<T>(task: () => Promise<T>) {
  try {
    return await task();
  } catch (e) {
    if (e instanceof UserError) return fail(e.message);
    throw e;
  }
}

/** Devuelve los datos o lanza un error legible (el detalle de la base de datos solo va al registro de la función). */
export function check<T>({ data, error }: { data: unknown; error: unknown }): T {
  if (error) {
    console.error(error);
    throw new UserError('La base de datos de JustMe rechazó la operación. No se guardó nada en este paso.');
  }
  return data as T;
}

export const mine = ({ db, userId }: Context, table: string, columns: string) =>
  db.from(table).select(columns).eq('user_id', userId);

/** Todas las filas, de mil en mil (lo más que devuelve una consulta). `order` debe dar un orden estable. */
export async function allRows<T>(ctx: Context, table: string, columns: string, order: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const page = check<T[]>(await mine(ctx, table, columns).order(order).range(from, from + 999));
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

// Las escrituras que leen y luego guardan se hacen en fila para que no se pisen entre sí.
let queue: Promise<unknown> = Promise.resolve();
export function inOrder<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task);
  queue = next.catch(() => {});
  return next;
}

export const today = (ctx: Context): string => dateKey(wallClock(new Date(), ctx.timeZone));
export const localDay = (ctx: Context, iso: string): string => dateKey(wallClock(new Date(iso), ctx.timeZone));

export const dateInput = z.iso.date().describe('Fecha aaaa-mm-dd');

export const READ = { readOnlyHint: true, openWorldHint: false };
/** Agrega algo nuevo: repetir la llamada lo duplica. */
export const ADD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Cambia o quita algo que ya existe. */
export const CHANGE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };
