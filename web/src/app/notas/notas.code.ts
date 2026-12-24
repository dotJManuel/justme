/**
 * Bloques de código: cómo se lee y se pinta su texto sin perder saltos de línea ni espacios.
 *
 * En el DOM los saltos son «\n» (el bloque usa `white-space: pre`). El navegador no pinta un «\n» final, así que un texto que
 * termina en salto lleva uno de más en el DOM: `paintCode` lo pone y `readCode` lo quita.
 */
import { Block, MAX_BLOCKS, codeText, escapeHtml, hasText, newBlock, plain, sanitizeInline, type Edit } from './notas.blocks';

const isBlockEl = (n: Node): boolean => n.nodeName === 'DIV' || n.nodeName === 'P';

/** El texto de un nodo; si el navegador metió <div> o <br> (teclados de celular, autocorrección), cuentan como saltos. */
function rawCode(root: Node): string {
  let out = '';
  let started = false;
  let closed = false;
  const visit = (node: Node) => {
    node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        if (!n.textContent) return;
        if (closed) out += '\n';
        closed = false;
        started = true;
        out += n.textContent;
      } else if (n.nodeName === 'BR') {
        if (closed) out += '\n';
        closed = false;
        started = true;
        // El <br> que cierra un <div> solo le da altura: no es otro salto.
        if (n.nextSibling || !isBlockEl(node) || node === root) out += '\n';
      } else if (isBlockEl(n)) {
        if (started) out += '\n';
        closed = false;
        started = true;
        visit(n);
        closed = true;
      } else visit(n);
    });
  };
  visit(root);
  return out.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
}

/** El código escrito en un bloque, en texto plano. */
export const readCode = (el: Node): string => rawCode(el).replace(/\n$/, '');

/** Lo que hay hasta el cursor (o hasta otro punto del bloque), en texto plano. */
export function codeBefore(el: Node, node: Node, offset: number): string {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.setEnd(node, offset);
  return rawCode(r.cloneContents());
}

/** Pinta código en el bloque. */
export function paintCode(el: HTMLElement, code: string) {
  el.textContent = code.endsWith('\n') ? code + '\n' : code;
}

/**
 * El texto con formato escrito en un bloque o celda. Los saltos de Mayús + Enter son «\n», con la misma regla del salto final
 * que el código; si el navegador ya puso un <br> al final, ese hace de relleno y no se quita nada.
 */
export function readRich(el: Element): string {
  const html = sanitizeInline(el.innerHTML);
  return /<br\s*\/?>$/i.test(el.innerHTML) ? html : trimBreak(html);
}

/** Quita un salto final, aunque esté dentro de una etiqueta de formato. */
export const trimBreak = (html: string): string => (/\n(<\/\w+>)*$/.test(html) ? sanitizeInline(html.replace(/\n((?:<\/\w+>)*)$/, '$1')) : html);

/** Pinta texto con formato (ya limpio) en el bloque. */
export function paintRich(el: HTMLElement, html: string) {
  el.innerHTML = plain(html).endsWith('\n') ? html + '\n' : html;
}

/** ¿El DOM tiene algo más que texto? (etiquetas que dejó el navegador o el formato de cuando era párrafo). */
export const isMessy = (el: Element): boolean => el.children.length > 0 && !(el.childNodes.length === 1 && el.firstChild?.nodeName === 'BR');

/** Sangría de la línea en la que termina `before`: la línea nueva empieza igual. */
export const indentOf = (before: string): string => /^[ \t]*/.exec(before.slice(before.lastIndexOf('\n') + 1))![0];

/** Texto con bloques ``` a bloques del doc: lo cercado, como código tal cual; lo demás, un párrafo por línea. Null si no hay cercas. */
export function fencedBlocks(text: string): Block[] | null {
  const lines = text.split('\n');
  if (!lines.some((l) => /^\s*```/.test(l))) return null;
  const out: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,})[^`]*$/.exec(lines[i]);
    if (!open) {
      out.push(newBlock('p', escapeHtml(lines[i])));
      continue;
    }
    const code: string[] = [];
    while (++i < lines.length && !(lines[i].trim().startsWith(open[1]) && /^`+$/.test(lines[i].trim()))) code.push(lines[i]);
    out.push(newBlock('code', codeText(code.join('\n'))));
  }
  return out;
}

/** ¿Lo copiado viene de un editor de código o de un bloque de código de una página? */
export function comesFromCode(data: Pick<DataTransfer, 'getData'>): boolean {
  const vscode = data.getData('vscode-editor-data');
  if (vscode) {
    try {
      const mode = (JSON.parse(vscode) as { mode?: string | null }).mode;
      return !!mode && mode !== 'plaintext' && mode !== 'markdown';
    } catch {
      return false;
    }
  }
  const html = data.getData('text/html');
  if (!/<pre[\s>]/i.test(html)) return false;
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  const pres = body.querySelectorAll('pre');
  return pres.length === 1 && pres[0].textContent?.trim() === body.textContent?.trim();
}

/** Mete bloques donde está el cursor: `before` y `after` son lo que había a cada lado. */
export function insertBlocks(blocks: Block[], index: number, before: string, after: string, added: Block[]): Edit | null {
  const b = blocks[index];
  if (!b || !hasText(b.type) || !added.length) return null;
  const head = plain(before) ? [{ ...b, text: before }] : [];
  const rest = blocks.slice(index + 1);
  const tail = plain(after) || !rest.length ? [newBlock('p', after)] : [];
  const next = [...blocks.slice(0, index), ...head, ...added, ...tail, ...rest];
  if (next.length > MAX_BLOCKS) return null;
  return { blocks: next, caret: { index: index + head.length + added.length - 1, pos: plain(added[added.length - 1].text).length } };
}
