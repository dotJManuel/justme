import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type Days, XP_PER, computeStreaks, countDone, dateKey, plain, sum, wallClock } from '../logic.ts';
import { CHANGE, type Context, READ, UserError, allRows, check, guard, inOrder, mine, reply, today } from '../shared.ts';

interface Habit {
  key: string;
  name: string;
  when_text: string;
  active: boolean;
}

export function registerMissions(server: McpServer, ctx: Context) {
  const loadHabits = async () =>
    check<Habit[]>(await mine(ctx, 'habits', 'key, name, when_text, active').order('position'));

  async function state() {
    const now = wallClock(new Date(), ctx.timeZone);
    const [habits, rows, settings] = await Promise.all([
      loadHabits(),
      allRows<{ date: string; habits: Days[string] }>(ctx, 'days', 'date, habits', 'date'),
      mine(ctx, 'settings', 'goal, freeze_min, active_days').maybeSingle(),
    ]);
    const days: Days = Object.fromEntries(rows.map((r) => [r.date, r.habits]));
    const s = check<{ goal: number; freeze_min: number; active_days: number[] } | null>(settings);
    const cfg = {
      habitKeys: habits.map((h) => h.key),
      goal: s?.goal ?? 6,
      freezeMin: s?.freeze_min ?? 15,
      activeDays: s?.active_days ?? [1, 2, 3, 4, 5],
    };
    const key = dateKey(now);
    const marked = days[key] ?? {};
    const done = countDone(days, key, cfg.habitKeys);
    const streak = computeStreaks(days, now, cfg);
    return {
      date: key,
      daily_goal: cfg.goal,
      done,
      left_for_streak: Math.max(0, cfg.goal - done),
      current_streak: streak.cur,
      best_streak: streak.best,
      freeze_available: streak.freezeReady,
      total_xp: sum(Object.keys(days).map((k) => countDone(days, k, cfg.habitKeys) * XP_PER)),
      missions: habits
        .filter((h) => h.active)
        .map((h) => ({ key: h.key, name: h.name, schedule: h.when_text, done: !!marked[h.key] })),
    };
  }

  server.registerTool(
    'get_missions',
    {
      title: 'Ver las misiones de hoy',
      description:
        'Misiones (hábitos) de hoy en JustMe: cuáles están hechas, cuáles faltan, la meta diaria, la racha y la experiencia.',
      inputSchema: z.object({}),
      annotations: READ,
    },
    () => guard(async () => reply(await state())),
  );

  server.registerTool(
    'set_missions',
    {
      title: 'Marcar o desmarcar misiones',
      description:
        'Marca como hechas (o desmarca) una o varias misiones de HOY. No se pueden cambiar días anteriores. ' +
        'Si son varias, mándalas juntas en una sola llamada.',
      inputSchema: z.object({
        missions: z.array(z.string().min(1).max(80)).min(1).max(50).describe('Nombre o clave de cada misión'),
        done: z.boolean().default(true).describe('false para desmarcar'),
      }),
      annotations: { ...CHANGE, idempotentHint: true },
    },
    ({ missions, done }) =>
      guard(() =>
        inOrder(async () => {
          const active = (await loadHabits()).filter((h) => h.active);
          const found = missions.map((wanted) => {
            const q = plain(wanted);
            let hits = active.filter((h) => plain(h.key) === q || plain(h.name) === q);
            if (!hits.length) hits = active.filter((h) => q && plain(h.name).includes(q));
            // Si una no se reconoce no se marca ninguna.
            if (hits.length === 1) return hits[0];
            const names = (hits.length ? hits : active).map((h) => h.name).join(', ');
            throw new UserError(
              hits.length
                ? `"${wanted}" coincide con varias misiones: ${names}. No se cambió nada.`
                : `No hay una misión activa "${wanted}". Las activas son: ${names}. No se cambió nada.`,
            );
          });

          const date = today(ctx);
          const row = check<{ habits: Days[string] } | null>(
            await mine(ctx, 'days', 'habits').eq('date', date).maybeSingle(),
          );
          const habits = { ...(row?.habits ?? {}) };
          for (const h of found) {
            if (!done) delete habits[h.key];
            else habits[h.key] ||= new Date().toISOString(); // si ya estaba, conserva la hora original
          }
          check(
            await ctx.db
              .from('days')
              .upsert(
                { user_id: ctx.userId, date, habits, updated_at: new Date().toISOString() },
                { onConflict: 'user_id,date' },
              ),
          );
          return reply({ [done ? 'marked' : 'unmarked']: found.map((h) => h.name), ...(await state()) });
        }),
      ),
  );
}
