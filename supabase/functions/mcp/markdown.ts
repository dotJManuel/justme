// Markdown a los bloques de un doc. La forma de cada bloque es la de web/src/app/notas/notas.blocks.ts:
// `text` solo admite <b>, <i>, <s>, <code> y <a href>; todo lo demás va escapado.
import type { Block } from './logic.ts';

export interface NewBlock extends Block {
  id: string;
  text: string;
}

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Formato en línea de Markdown a las etiquetas del editor. Nunca sale HTML que no se haya generado aquí. */
export function inline(raw: string): string {
  // El código y los enlaces se apartan primero para que su contenido no se interprete.
  const kept: string[] = [];
  const keep = (html: string) => `\u0000${kept.push(html) - 1}\u0000`;
  const marks = (s: string): string =>
    s
      .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<b>$1</b>')
      .replace(/~~(\S(?:.*?\S)?)~~/g, '<s>$1</s>')
      .replace(/\*(\S(?:[^*]*?\S)?)\*/g, '<i>$1</i>');
  const text = raw
    .replace(/\u0000/g, '')
    .replace(/`([^`]+)`/g, (_m, code: string) => keep(`<code>${escapeHtml(code)}</code>`))
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s<>"')]+)\)/g, (_m, label: string, url: string) =>
      keep(`<a href="${escapeHtml(url)}">${marks(escapeHtml(label))}</a>`),
    );
  return marks(escapeHtml(text)).replace(/&lt;br *\/?&gt;/gi, '\n').replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)]);
}

const block = (type: string, text = '', extra: Partial<Block> = {}): NewBlock => ({
  id: crypto.randomUUID(),
  type,
  text,
  ...extra,
});

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .slice(0, 30)
    .map((c) => inline(c.trim().slice(0, 2000)));

export function markdownToBlocks(markdown: string): NewBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: NewBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    let m: RegExpMatchArray | null;
    if (!line) continue;
    if (line.startsWith('```')) {
      const code: string[] = [];
      // Cierra una línea que solo tenga una cerca igual o más larga que la que abrió.
      const mark = line.match(/^`+/)![0];
      while (++i < lines.length && !(lines[i].trim().startsWith(mark) && /^`+$/.test(lines[i].trim()))) code.push(lines[i]);
      out.push(block('code', escapeHtml(code.join('\n').slice(0, 20000))));
    } else if (line.startsWith('|')) {
      const rows: string[][] = [];
      for (; i < lines.length && lines[i].trim().startsWith('|'); i++) {
        if (!/^[\s|:-]+$/.test(lines[i])) rows.push(cells(lines[i]));
      }
      i--;
      const cols = Math.max(1, ...rows.map((r) => r.length));
      if (rows.length) {
        out.push(block('table', '', { rows: rows.slice(0, 30).map((r) => [...r, ...Array(cols - r.length).fill('')]) }));
      }
    } else if (/^(-{3,}|\*{3,})$/.test(line)) out.push(block('hr'));
    else if ((m = line.match(/^# +(.*)$/))) out.push(block('h1', inline(m[1])));
    else if ((m = line.match(/^#{2,6} +(.*)$/))) out.push(block('h2', inline(m[1])));
    else if ((m = line.match(/^[-*] +\[([ xX])\] *(.*)$/))) out.push(block('todo', inline(m[2]), { done: m[1] !== ' ' }));
    else if ((m = line.match(/^[-*] +(.*)$/))) out.push(block('ul', inline(m[1])));
    else if ((m = line.match(/^\d+[.)] +(.*)$/))) out.push(block('ol', inline(m[1])));
    else if ((m = line.match(/^> ?(.*)$/))) out.push(block('quote', inline(m[1])));
    else out.push(block('p', inline(line)));
  }
  return out;
}
