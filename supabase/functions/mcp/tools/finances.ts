// Finanzas. Mismas reglas que web/src/app (finanzas.calc.ts, add/*.ts y finanzas.service.ts). En la base:
// section 'tarjeta' | 'fijos'; kind 'cargo' (préstamo) | 'abono' (pago recibido); direction 'recibido' | 'dado'.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { currentCutPeriod, plain, round2, sum, wallClock, zonedToIso } from '../logic.ts';
import {
  ADD,
  CHANGE,
  type Context,
  READ,
  UserError,
  allRows,
  check,
  dateInput,
  guard,
  inOrder,
  localDay,
  mine,
  reply,
  today,
} from '../shared.ts';

interface Card {
  id: string;
  name: string;
  cut_day: number;
  active: boolean;
}
interface Named {
  id: string;
  scope: string;
  name: string;
  active: boolean;
}
interface Expense {
  id: string;
  card_id: string | null;
  section: 'tarjeta' | 'fijos';
  concept_id: string | null;
  concept_text: string;
  installment: string;
  total: number | null;
  amount: number;
  purchased_at: string | null;
  pinned: boolean;
}
interface Debt {
  id: string;
  person_id: string;
  kind: 'cargo' | 'abono';
  concept_id: string | null;
  concept_text: string;
  amount: number;
  date: string | null;
  applies_to: string | null;
  payment_id: string | null;
  archived: boolean;
}
interface Family {
  id: string;
  direction: 'recibido' | 'dado';
  concept_id: string | null;
  concept_text: string;
  person_id: string | null;
  date: string | null;
  amount: number;
}

const DEBT_COLS = 'id, person_id, kind, concept_id, concept_text, amount, date, applies_to, payment_id, archived';

const money = z.number().positive().max(9_999_999_999).describe('Monto en pesos');
const NO_RETRY = ' Cada llamada crea un registro: si algo falla, consulta antes de repetirla.';

export function registerFinances(server: McpServer, ctx: Context) {
  // ── Catálogos ─────────────────────────────────────────────────────────

  const cards = async () =>
    check<Card[]>(await mine(ctx, 'fin_cards', 'id, name, cut_day, active').order('created_at'));
  const people = async () =>
    check<Named[]>(await mine(ctx, 'fin_people', 'id, scope, name, active').order('created_at'));
  const concepts = async () =>
    check<Named[]>(await mine(ctx, 'fin_concepts', 'id, scope, name, active').order('created_at'));
  const debts = () => allRows<Debt>(ctx, 'fin_debts', DEBT_COLS, 'id');

  const nameOf = (list: { id: string; name: string }[], id: string | null) => list.find((x) => x.id === id)?.name ?? '';
  const conceptName = (list: Named[], r: { concept_id: string | null; concept_text: string }) =>
    r.concept_text || nameOf(list, r.concept_id);

  /** Busca por nombre (sin importar acentos ni mayúsculas) entre las opciones activas; nunca crea una. */
  function pick<T extends { name: string; active: boolean }>(options: T[], wanted: string, what: string): T {
    const active = options.filter((o) => o.active);
    const q = plain(wanted);
    let hits = active.filter((o) => plain(o.name) === q);
    if (!hits.length) hits = active.filter((o) => q && plain(o.name).includes(q));
    if (hits.length === 1) return hits[0];
    const names = (hits.length ? hits : active).map((o) => o.name).join(', ') || 'ninguna';
    throw new UserError(
      hits.length
        ? `"${wanted}" coincide con varias: ${names}. No se guardó nada.`
        : `No hay ${what} "${wanted}". Disponibles: ${names}. Se dan de alta en la app. No se guardó nada.`,
    );
  }

  const person = async (name: string, scope: 'deudor' | 'familia') =>
    pick((await people()).filter((p) => p.scope === scope), name, 'una persona');

  /** Si el texto es un concepto del catálogo se enlaza; si no, queda como texto libre (igual que la app). */
  async function concept(scope: 'gasto' | 'movimiento' | 'familia', raw: string) {
    const text = raw.trim();
    const hit = (await concepts()).find(
      (c) => c.scope === scope && c.active && c.name.trim().toLowerCase() === text.toLowerCase(),
    );
    return hit ? { concept_id: hit.id, concept_text: '' } : { concept_id: null, concept_text: text };
  }

  const insert = async <T>(table: string, row: Record<string, unknown>) =>
    check<T>(await ctx.db.from(table).insert({ user_id: ctx.userId, ...row }).select('*').single());

  // ── Préstamos ─────────────────────────────────────────────────────────

  /** Lo que falta de cada préstamo (id → saldo). */
  function balances(rows: Debt[]): Map<string, number> {
    const paid = new Map<string, number>();
    for (const d of rows) {
      if (d.kind === 'abono' && d.applies_to) paid.set(d.applies_to, (paid.get(d.applies_to) ?? 0) + Number(d.amount));
    }
    return new Map(
      rows.filter((d) => d.kind === 'cargo').map((d) => [d.id, round2(Number(d.amount) - (paid.get(d.id) ?? 0))]),
    );
  }

  /** Los préstamos que quedaron saldados pasan a "pagados", como en la app. */
  async function archiveSettled(ids: string[]) {
    const rows = await debts();
    const owed = balances(rows);
    const done = ids.filter((id) => (owed.get(id) ?? 1) <= 0 && !rows.find((d) => d.id === id)?.archived);
    if (!done.length) return;
    check(await ctx.db.from('fin_debts').update({ archived: true }).eq('user_id', ctx.userId).in('id', done));
  }

  // ── Consultas ─────────────────────────────────────────────────────────

  server.registerTool(
    'get_expense_summary',
    {
      title: 'Resumen de gastos',
      description:
        'Lo que toca pagar este mes: por tarjeta de crédito (con su corte en curso), gastos fijos, ingreso y balance. ' +
        'Montos en pesos mexicanos. Con detailed=true incluye cada compra y gasto.',
      inputSchema: z.object({ detailed: z.boolean().default(false) }),
      annotations: READ,
    },
    ({ detailed }) =>
      guard(async () => {
        const [settings, cardRows, rows, names] = await Promise.all([
          mine(ctx, 'fin_settings', 'monthly_income').maybeSingle(),
          cards(),
          allRows<Expense>(
            ctx,
            'fin_expenses',
            'id, card_id, section, concept_id, concept_text, installment, total, amount, purchased_at, pinned',
            'created_at',
          ),
          concepts(),
        ]);
        const income = Number(check<{ monthly_income: number } | null>(settings)?.monthly_income ?? 0);
        const item = (e: Expense) => ({
          id: e.id,
          concept: conceptName(names, e),
          monthly_amount: Number(e.amount),
          ...(e.installment ? { installment: e.installment, purchase_total: Number(e.total ?? 0) } : {}),
          ...(e.purchased_at ? { date: localDay(ctx, e.purchased_at) } : {}),
          ...(e.pinned ? { recurring: true } : {}),
        });
        const now = wallClock(new Date(), ctx.timeZone);
        // Igual que en la app: las tarjetas desactivadas no entran en el resumen.
        const byCard = cardRows
          .filter((c) => c.active)
          .map((c) => {
            const own = rows.filter((e) => e.card_id === c.id);
            return {
              card: c.name,
              current_cut: currentCutPeriod(c.cut_day, now).label,
              to_pay: sum(own.map((e) => Number(e.amount))),
              ...(detailed ? { purchases: own.map(item) } : {}),
            };
          });
        const fixed = rows.filter((e) => e.section === 'fijos');
        const cardsTotal = sum(byCard.map((c) => c.to_pay));
        const fixedTotal = sum(fixed.map((e) => Number(e.amount)));
        const total = round2(cardsTotal + fixedTotal);
        return reply({
          cards: byCard,
          cards_total: cardsTotal,
          fixed_total: fixedTotal,
          ...(detailed ? { fixed_expenses: fixed.map(item) } : {}),
          grand_total: total,
          monthly_income: income,
          balance: round2(income - total),
        });
      }),
  );

  server.registerTool(
    'get_card_cuts',
    {
      title: 'Cortes de tarjetas',
      description: 'Cortes guardados de cada tarjeta: periodo, monto, pagado y pendiente. Y el corte en curso.',
      inputSchema: z.object({ card: z.string().optional() }),
      annotations: READ,
    },
    ({ card }) =>
      guard(async () => {
        const all = await cards();
        const chosen = card ? [pick(all, card, 'una tarjeta')] : all.filter((c) => c.active);
        const cuts = await allRows<{ card_id: string; period: string; period_end: string | null; amount: number; paid: number }>(
          ctx,
          'fin_cuts',
          'card_id, period, period_end, amount, paid',
          'created_at',
        );
        const now = wallClock(new Date(), ctx.timeZone);
        return reply(
          chosen.map((c) => ({
            card: c.name,
            cut_day: c.cut_day,
            current_cut: currentCutPeriod(c.cut_day, now),
            saved_cuts: cuts
              .filter((x) => x.card_id === c.id && x.period_end)
              .sort((a, b) => b.period_end!.localeCompare(a.period_end!))
              .slice(0, 12)
              .map((x) => ({
                period: x.period,
                ends: x.period_end,
                amount: Number(x.amount),
                paid: Number(x.paid),
                pending: round2(Number(x.amount) - Number(x.paid)),
              })),
          })),
        );
      }),
  );

  server.registerTool(
    'get_loans',
    {
      title: 'Dinero que me deben',
      description:
        'Préstamos y pagos recibidos: cuánto debe cada persona, cada préstamo con su saldo y los pagos sin aplicar. ' +
        'Los ids sirven para apply_payment. Con include_paid=true incluye los préstamos ya saldados.',
      inputSchema: z.object({ person: z.string().optional(), include_paid: z.boolean().default(false) }),
      annotations: READ,
    },
    ({ person: who, include_paid }) =>
      guard(async () => {
        const [persons, names, rows] = await Promise.all([people(), concepts(), debts()]);
        const debtors = persons.filter((p) => p.scope === 'deudor');
        // Para consultar también cuentan las personas desactivadas: lo que deben sigue siendo dinero.
        const only = who ? pick(debtors.map((p) => ({ ...p, active: true })), who, 'una persona') : null;
        const owed = balances(rows);
        const of = (d: Debt) => ({
          id: d.id,
          concept: conceptName(names, d),
          date: d.date,
          amount: Number(d.amount),
        });
        const result = debtors
          .filter((p) => (!only || p.id === only.id) && rows.some((d) => d.person_id === p.id))
          .map((p) => {
            const own = rows
              .filter((d) => d.person_id === p.id)
              .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));
            const lent = sum(own.filter((d) => d.kind === 'cargo').map((d) => Number(d.amount)));
            const paid = sum(own.filter((d) => d.kind === 'abono').map((d) => Number(d.amount)));
            return {
              person: p.name,
              lent,
              paid,
              pending: round2(lent - paid),
              loans: own
                .filter((d) => d.kind === 'cargo' && (include_paid || (owed.get(d.id) ?? 0) > 0))
                .map((d) => ({
                  ...of(d),
                  balance: owed.get(d.id),
                  payments: own.filter((x) => x.applies_to === d.id).map(of),
                })),
              unapplied_payments: own.filter((d) => d.kind === 'abono' && !d.applies_to).map(of),
            };
          });
        return reply({ total_pending: sum(result.map((r) => r.pending)), people: result });
      }),
  );

  server.registerTool(
    'get_family_money',
    {
      title: 'Dinero con familia',
      description: 'Dinero recibido de la familia y dado a la familia, con totales. Se puede filtrar por fechas.',
      inputSchema: z.object({ from: dateInput.optional(), to: dateInput.optional() }),
      annotations: READ,
    },
    ({ from, to }) =>
      guard(async () => {
        const [persons, names, rows] = await Promise.all([
          people(),
          concepts(),
          allRows<Family>(ctx, 'fin_family', 'id, direction, concept_id, concept_text, person_id, date, amount', 'id'),
        ]);
        const chosen = rows
          .filter((m) => (!from || (m.date ?? '') >= from) && (!to || (!!m.date && m.date <= to)))
          .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
        const total = (d: Family['direction']) => sum(chosen.filter((m) => m.direction === d).map((m) => Number(m.amount)));
        return reply({
          received: total('recibido'),
          given: total('dado'),
          left: round2(total('recibido') - total('dado')),
          count: chosen.length,
          movements: chosen.slice(0, 200).map((m) => ({
            direction: m.direction === 'recibido' ? 'received' : 'given',
            concept: conceptName(names, m),
            person: nameOf(persons, m.person_id),
            date: m.date,
            amount: Number(m.amount),
          })),
        });
      }),
  );

  server.registerTool(
    'get_finance_catalogs',
    {
      title: 'Tarjetas, personas y conceptos',
      description: 'Tarjetas, personas (deudores y familia) y conceptos dados de alta, para usar sus nombres exactos.',
      inputSchema: z.object({}),
      annotations: READ,
    },
    () =>
      guard(async () => {
        const [c, p, k] = await Promise.all([cards(), people(), concepts()]);
        const names = (list: Named[], scope: string) => list.filter((x) => x.scope === scope && x.active).map((x) => x.name);
        return reply({
          cards: c.filter((x) => x.active).map((x) => ({ name: x.name, cut_day: x.cut_day })),
          debtors: names(p, 'deudor'),
          family: names(p, 'familia'),
          concepts: { expense: names(k, 'gasto'), loan: names(k, 'movimiento'), family: names(k, 'familia') },
        });
      }),
  );

  server.registerTool(
    'get_finance_history',
    {
      title: 'Historial de finanzas',
      description: 'Altas, cambios y borrados recientes en finanzas, del más nuevo al más antiguo, con la fila antes y después.',
      inputSchema: z.object({ limit: z.number().int().min(1).max(100).default(30) }),
      annotations: READ,
    },
    ({ limit }) =>
      guard(async () => {
        const [persons, names, cardRows, log] = await Promise.all([
          people(),
          concepts(),
          cards(),
          mine(ctx, 'fin_audit', 'at, table_name, action, old_row, new_row').order('id', { ascending: false }).limit(limit),
        ]);
        /** Quita lo interno y cambia los ids de catálogo por sus nombres. */
        const readable = (row: Record<string, unknown> | null) => {
          if (!row) return undefined;
          const { user_id, person_id, concept_id, card_id, ...rest } = row as Record<string, string>;
          return {
            ...rest,
            ...(person_id ? { person: nameOf(persons, person_id) } : {}),
            ...(concept_id ? { concept: nameOf(names, concept_id) } : {}),
            ...(card_id ? { card: nameOf(cardRows, card_id) } : {}),
          };
        };
        return reply(
          check<{ at: string; table_name: string; action: string; old_row: never; new_row: never }[]>(log).map((e) => ({
            date: localDay(ctx, e.at),
            table: e.table_name,
            action: e.action,
            before: readable(e.old_row),
            after: readable(e.new_row),
          })),
        );
      }),
  );

  // ── Capturas ──────────────────────────────────────────────────────────

  server.registerTool(
    'add_expense',
    {
      title: 'Agregar un gasto',
      description:
        'Agrega un gasto: con card es una compra de tarjeta; sin card es un gasto fijo mensual. amount es lo que toca ' +
        'pagar este mes; en compras a meses manda también installment (por ejemplo "01/06") y total.' +
        NO_RETRY +
        ' Las compras de Santander pueden registrarse solas desde el correo: revisa que no exista ya.',
      inputSchema: z.object({
        concept: z.string().trim().min(1).max(120),
        amount: money,
        card: z.string().optional(),
        installment: z.string().max(20).default(''),
        total: money.optional(),
        date: dateInput.optional().describe('Fecha de la compra; por defecto, hoy'),
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
        recurring: z.boolean().default(false),
      }),
      annotations: ADD,
    },
    (a) =>
      guard(async () => {
        const card = a.card ? pick(await cards(), a.card, 'una tarjeta') : null;
        if (!card && (a.installment || a.total || a.date || a.time || a.recurring)) {
          throw new UserError('Sin card es un gasto fijo, que solo lleva concepto y monto mensual. No se guardó nada.');
        }
        const now = wallClock(new Date(), ctx.timeZone);
        const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        const row = await insert<Expense>('fin_expenses', {
          section: card ? 'tarjeta' : 'fijos',
          card_id: card?.id ?? null,
          ...(await concept('gasto', a.concept)),
          installment: card ? a.installment.trim() : '',
          total: card ? round2(a.total ?? a.amount) : null,
          amount: round2(a.amount),
          purchased_at: card ? zonedToIso(a.date ?? today(ctx), a.time ?? clock, ctx.timeZone) : null,
          pinned: !!card && a.recurring,
        });
        return reply({ added_expense: { id: row.id, concept: a.concept, amount: row.amount, card: card?.name ?? 'gasto fijo' } });
      }),
  );

  server.registerTool(
    'add_loan',
    {
      title: 'Agregar un préstamo',
      description:
        'Registra dinero que presté a una persona. Si lo presté usando una tarjeta, manda card y quedará también como ' +
        'compra en esa tarjeta.' +
        NO_RETRY,
      inputSchema: z.object({
        person: z.string(),
        amount: money,
        concept: z.string().max(100).default(''),
        date: dateInput.optional(),
        card: z.string().optional(),
      }),
      annotations: ADD,
    },
    (a) =>
      guard(async () => {
        const who = await person(a.person, 'deudor');
        // Se valida la tarjeta antes de guardar nada.
        const card = a.card ? pick(await cards(), a.card, 'una tarjeta') : null;
        const date = a.date ?? today(ctx);
        const amount = round2(a.amount);
        const row = await insert<Debt>('fin_debts', {
          person_id: who.id,
          kind: 'cargo',
          ...(await concept('movimiento', a.concept)),
          amount,
          date,
        });
        if (card) {
          const now = wallClock(new Date(), ctx.timeZone);
          const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
          try {
            await insert('fin_expenses', {
              section: 'tarjeta',
              card_id: card.id,
              concept_id: null,
              concept_text: `${a.concept.trim() || 'Préstamo'} · ${who.name}`.slice(0, 120),
              installment: '',
              total: amount,
              amount,
              purchased_at: zonedToIso(date, clock, ctx.timeZone),
            });
          } catch {
            throw new UserError(
              `El préstamo SÍ se guardó (id ${row.id}), pero falló la compra en ${card.name}. No repitas el préstamo: ` +
                'agrega solo el gasto con add_expense.',
            );
          }
        }
        return reply({ added_loan: { id: row.id, person: who.name, amount, date, ...(card ? { card: card.name } : {}) } });
      }),
  );

  server.registerTool(
    'add_payment',
    {
      title: 'Agregar un pago recibido',
      description:
        'Registra un pago que me hizo una persona. Por defecto se aplica a sus préstamos pendientes del más antiguo al ' +
        'más reciente. Con apply_to se reparte a préstamos concretos (ids de get_loans); con auto_apply=false queda sin ' +
        'aplicar. Lo que sobre queda sin aplicar.' +
        NO_RETRY,
      inputSchema: z.object({
        person: z.string(),
        amount: money,
        concept: z.string().max(200).default(''),
        date: dateInput.optional(),
        auto_apply: z.boolean().default(true),
        apply_to: z.array(z.object({ loan_id: z.uuid(), amount: money })).max(100).optional(),
      }),
      annotations: ADD,
    },
    (a) =>
      guard(() =>
        inOrder(async () => {
          const who = await person(a.person, 'deudor');
          const rows = await debts();
          const owed = balances(rows);
          const pending = rows
            .filter((d) => d.kind === 'cargo' && d.person_id === who.id && (owed.get(d.id) ?? 0) > 0)
            .sort((x, y) => (x.date ?? '9999').localeCompare(y.date ?? '9999'));

          let left = round2(a.amount);
          const parts: { applies_to: string | null; amount: number }[] = [];
          if (a.apply_to?.length) {
            if (new Set(a.apply_to.map((x) => x.loan_id)).size !== a.apply_to.length) {
              throw new UserError('Hay un préstamo repetido en apply_to. No se guardó nada.');
            }
            for (const x of a.apply_to) {
              const amount = round2(x.amount);
              if (!pending.some((d) => d.id === x.loan_id)) {
                throw new UserError(`${x.loan_id} no es un préstamo pendiente de ${who.name}. No se guardó nada.`);
              }
              if (amount > owed.get(x.loan_id)!) {
                throw new UserError('Un préstamo no puede recibir más de lo que se debe de él. No se guardó nada.');
              }
              parts.push({ applies_to: x.loan_id, amount });
              left = round2(left - amount);
            }
            if (left < 0) throw new UserError('Repartiste más de lo que pagó. No se guardó nada.');
          } else if (a.auto_apply) {
            for (const d of pending) {
              const amount = Math.min(owed.get(d.id)!, left);
              if (amount <= 0) break;
              parts.push({ applies_to: d.id, amount });
              left = round2(left - amount);
            }
          }
          if (left > 0) parts.push({ applies_to: null, amount: left });

          const date = a.date ?? today(ctx);
          const kind = await concept('movimiento', a.concept);
          const paymentId = crypto.randomUUID();
          // Una sola inserción: o se guarda el pago completo o nada.
          check(
            await ctx.db.from('fin_debts').insert(
              parts.map((p) => ({
                user_id: ctx.userId,
                person_id: who.id,
                kind: 'abono',
                ...kind,
                ...p,
                date,
                payment_id: paymentId,
              })),
            ),
          );
          await archiveSettled(parts.flatMap((p) => (p.applies_to ? [p.applies_to] : [])));
          const names = await concepts();
          return reply({
            added_payment: { person: who.name, amount: round2(a.amount), date },
            applied: parts.map((p) => {
              const loan = rows.find((d) => d.id === p.applies_to);
              return loan
                ? { loan: conceptName(names, loan) || 'Sin concepto', amount: p.amount, balance_left: round2(owed.get(loan.id)! - p.amount) }
                : { loan: null, amount: p.amount };
            }),
          });
        }),
      ),
  );

  server.registerTool(
    'apply_payment',
    {
      title: 'Aplicar un pago a un préstamo',
      description:
        'Aplica un pago ya registrado y sin aplicar a un préstamo pendiente de la misma persona (ids de get_loans). ' +
        'Si el pago es mayor que el saldo, lo que sobra queda sin aplicar.',
      inputSchema: z.object({ payment_id: z.uuid().describe('id de un unapplied_payment'), loan_id: z.uuid() }),
      annotations: CHANGE,
    },
    ({ payment_id, loan_id }) =>
      guard(() =>
        inOrder(async () => {
          const rows = await debts();
          const payment = rows.find((d) => d.id === payment_id && d.kind === 'abono');
          const loan = rows.find((d) => d.id === loan_id && d.kind === 'cargo');
          if (!payment) throw new UserError('No existe ese pago. No se cambió nada.');
          if (payment.applies_to) throw new UserError('Ese pago ya está aplicado a un préstamo. No se cambió nada.');
          if (!loan || loan.person_id !== payment.person_id) {
            throw new UserError('El préstamo no existe o es de otra persona. No se cambió nada.');
          }
          const balance = balances(rows).get(loan.id)!;
          if (balance <= 0) throw new UserError('Ese préstamo ya está saldado. No se cambió nada.');
          const applied = Math.min(balance, Number(payment.amount));
          const rest = round2(Number(payment.amount) - applied);

          // Primero se guarda el sobrante; si falla el cambio del pago, se retira para no contar dinero de más.
          const extra = rest > 0
            ? await insert<Debt>('fin_debts', {
                person_id: payment.person_id,
                kind: 'abono',
                concept_id: payment.concept_id,
                concept_text: payment.concept_text,
                amount: rest,
                date: payment.date,
                payment_id: payment.payment_id,
              })
            : null;
          const { data, error } = await ctx.db
            .from('fin_debts')
            .update({ applies_to: loan.id, amount: applied })
            .eq('user_id', ctx.userId)
            .eq('id', payment.id)
            .is('applies_to', null)
            .select('id');
          if (error || !data?.length) {
            console.error(error);
            if (extra) check(await ctx.db.from('fin_debts').delete().eq('user_id', ctx.userId).eq('id', extra.id));
            throw new UserError('No se pudo aplicar el pago. No se cambió nada.');
          }
          await archiveSettled([loan.id]);
          return reply({ applied, loan_balance_left: round2(balance - applied), unapplied_rest: rest });
        }),
      ),
  );

  server.registerTool(
    'add_family_movement',
    {
      title: 'Agregar dinero con familia',
      description:
        'Registra dinero recibido de la familia (direction="received", lleva concept) o dado a un familiar ' +
        '(direction="given", lleva person).' +
        NO_RETRY,
      inputSchema: z.object({
        direction: z.enum(['received', 'given']),
        amount: money,
        concept: z.string().max(120).default(''),
        person: z.string().optional(),
        date: dateInput.optional(),
      }),
      annotations: ADD,
    },
    (a) =>
      guard(async () => {
        const received = a.direction === 'received';
        if (received && !a.concept.trim()) throw new UserError('Un recibido necesita concept. No se guardó nada.');
        if (!received && !a.person) throw new UserError('Un dado necesita person (para quién). No se guardó nada.');
        const who = a.person ? await person(a.person, 'familia') : null;
        const date = a.date ?? today(ctx);
        const row = await insert<Family>('fin_family', {
          direction: received ? 'recibido' : 'dado',
          ...(await concept('familia', a.concept)),
          person_id: who?.id ?? null,
          amount: round2(a.amount),
          date,
        });
        return reply({ added: { id: row.id, direction: a.direction, amount: row.amount, person: who?.name, date } });
      }),
  );
}
