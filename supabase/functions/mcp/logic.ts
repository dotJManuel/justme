// Cálculos de la app que el MCP necesita. Es una copia de web/src/app (habits/streaks.ts y finanzas/finanzas.calc.ts):
// si cambias una regla allá, cámbiala aquí. Sin dependencias, para que se puedan probar solos.

export const XP_PER = 10;
const MN = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export type Days = Record<string, Record<string, boolean | string>>;

export interface RachaConfig {
  habitKeys: string[];
  goal: number;
  freezeMin: number;
  /** Días obligatorios, 0 = domingo ... 6 = sábado. */
  activeDays: number[];
}

// ── Fechas ──────────────────────────────────────────────────────────────

/**
 * La hora de pared de `timeZone` como Date "local". La función corre en UTC y sin esto, de noche, "hoy" sería mañana.
 */
export function wallClock(instant: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(instant);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return new Date(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
}

export function dateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseKey(k: string): Date {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// ── Racha ───────────────────────────────────────────────────────────────

export function countDone(days: Days, k: string, habitKeys: string[]): number {
  const h = days[k] ?? {};
  return habitKeys.filter((x) => h[x]).length;
}

export function computeStreaks(days: Days, today: Date, cfg: RachaConfig) {
  const done = (k: string) => countDone(days, k, cfg.habitKeys);
  let run = 0;
  let best = 0;
  let sinceFreeze = 0;
  let recovering = false;

  const keys = Object.keys(days)
    .filter((k) => done(k) > 0)
    .sort();
  if (keys.length) {
    const todayKey = dateKey(today);
    const d = parseKey(keys[0]);
    while (d <= today) {
      const k = dateKey(d);
      if (done(k) >= cfg.goal) {
        run++;
        sinceFreeze++;
        recovering = false;
        best = Math.max(best, run);
      } else if (cfg.activeDays.includes(d.getDay()) && k !== todayKey) {
        if (sinceFreeze >= cfg.freezeMin) {
          sinceFreeze = 0;
          recovering = true;
        } else {
          run = 0;
          sinceFreeze = 0;
          recovering = false;
        }
      }
      d.setDate(d.getDate() + 1);
    }
  }
  return { cur: run, best, recovering, freezeReady: !recovering && sinceFreeze >= cfg.freezeMin };
}

// ── Finanzas ────────────────────────────────────────────────────────────

export const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
export const sum = (xs: number[]): number => round2(xs.reduce((a, b) => a + b, 0));

/** Día `day` de un mes; si el mes es más corto (por ejemplo 31 en febrero), su último día. */
function cutDate(year: number, month: number, day: number): Date {
  return new Date(year, month, Math.min(day, new Date(year, month + 1, 0).getDate()));
}

/** Corte en curso: desde el día siguiente al corte anterior hasta el próximo día de corte. */
export function currentCutPeriod(cutDay: number, today: Date) {
  const thisMonth = cutDate(today.getFullYear(), today.getMonth(), cutDay);
  const end = today.getDate() <= thisMonth.getDate() ? thisMonth : cutDate(today.getFullYear(), today.getMonth() + 1, cutDay);
  const prevEnd = cutDate(end.getFullYear(), end.getMonth() - 1, cutDay);
  const start = new Date(prevEnd.getFullYear(), prevEnd.getMonth(), prevEnd.getDate() + 1);
  const part = (d: Date) => `${d.getDate()} ${MN[d.getMonth()]}`;
  return { start: dateKey(start), end: dateKey(end), label: `${part(start)} a ${part(end)}` };
}

// ── Texto ───────────────────────────────────────────────────────────────

/** Minúsculas y sin acentos, para buscar ("cafe" encuentra "Café"). */
export const plain = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

export interface Block {
  type: string;
  text?: string;
  done?: boolean;
  rows?: string[][];
  icon?: string;
  ref?: string;
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };

/** Texto visible de un bloque: sin las etiquetas de formato y con los caracteres sin escapar. */
export const visible = (html: string): string =>
  html.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITIES[m]);

/** Los bloques de un doc como texto tipo Markdown. */
export function blocksToText(blocks: Block[]): string {
  return blocks
    .map((b) => {
      // Un salto dentro de un bloque va como <br>: así update_doc no lo confunde con otro bloque.
      const line = (html: string) => visible(html).replace(/\n/g, '<br>');
      const text = b.type === 'code' ? visible(b.text ?? '') : line(b.text ?? '');
      switch (b.type) {
        case 'h1':
          return `# ${text}`;
        case 'h2':
          return `## ${text}`;
        case 'ul':
          return `- ${text}`;
        case 'ol':
          return `1. ${text}`;
        case 'todo':
          return `- [${b.done ? 'x' : ' '}] ${text}`;
        case 'quote':
          return `> ${text}`;
        case 'callout':
          return `> ${b.icon ?? ''} ${text}`;
        case 'code': {
          // Entre cercas, para que al editarlo con update_doc siga siendo código con sus saltos y espacios.
          const mark = '`'.repeat(Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length)) + 1);
          return `${mark}\n${text}\n${mark}`;
        }
        case 'table':
          return (b.rows ?? []).map((row) => `| ${row.map(line).join(' | ')} |`).join('\n');
        case 'page':
          return b.ref ? `[Subpágina, id ${b.ref}]` : '';
        case 'image':
          return text ? `[Imagen: ${text}]` : '[Imagen]';
        case 'hr':
          return '---';
        case 'toc':
          return '';
        default:
          return text;
      }
    })
    .filter(Boolean)
    .join('\n');
}

/** Fecha (aaaa-mm-dd) y hora (HH:MM) de `timeZone` a ISO en UTC. */
export function zonedToIso(date: string, time: string, timeZone: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, min);
  const w = wallClock(new Date(guess), timeZone);
  const offset = Date.UTC(w.getFullYear(), w.getMonth(), w.getDate(), w.getHours(), w.getMinutes()) - guess;
  return new Date(guess - offset).toISOString();
}
