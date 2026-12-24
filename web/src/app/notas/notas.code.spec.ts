import { applyShortcut, blocksToMarkdown, newBlock, parseBlocks, serializeBlocks } from './notas.blocks';
import { codeBefore, comesFromCode, fencedBlocks, indentOf, insertBlocks, isMessy, paintCode, paintRich, readCode, readRich, trimBreak } from './notas.code';

const CODE = 'function a() {\n  if (x) {\n\n\treturn "<b>&nbsp;";\n  }\n}';
const el = (html: string) => {
  const d = document.createElement('div');
  d.innerHTML = html;
  return d;
};
const clip = (data: Record<string, string>) => ({ getData: (t: string) => data[t] ?? '' });

describe('leer y pintar código', () => {
  it('conserva saltos, líneas vacías, tabuladores y saltos finales', () => {
    for (const code of ['', 'a', CODE, 'a\n', 'a\n\n', '\n', '\n  a', '  a  ']) {
      const d = el('');
      paintCode(d, code);
      expect(readCode(d)).toBe(code);
    }
  });

  it('entiende los <div> y <br> que mete el navegador', () => {
    expect(readCode(el('a {<div>  b</div><div><br></div><div>}</div>'))).toBe('a {\n  b\n\n}');
    expect(readCode(el('<div>a</div><div>b</div>'))).toBe('a\nb');
    expect(readCode(el('a<br>b'))).toBe('a\nb');
    expect(readCode(el('<div>a</div>b'))).toBe('a\nb');
    expect(readCode(el('<br>'))).toBe('');
    expect(isMessy(el('<br>'))).toBe(false);
    expect(isMessy(el('a<div>b</div>'))).toBe(true);
  });

  it('sabe qué hay antes del cursor y su sangría', () => {
    const d = el('');
    paintCode(d, CODE);
    const before = codeBefore(d, d.firstChild!, 23);
    expect(before).toBe(CODE.slice(0, 23));
    expect(indentOf(before)).toBe('  ');
    expect(indentOf('a')).toBe('');
  });

  it('sobrevive a guardar y volver a cargar', () => {
    const [code] = fencedBlocks('```\n' + CODE + '\n```')!;
    const back = parseBlocks(JSON.parse(JSON.stringify(serializeBlocks([code]))));
    const d = el(back[0].text);
    expect(readCode(d)).toBe(CODE);
  });
});

describe('pegar código', () => {
  it('lo cercado con ``` es un bloque de código', () => {
    const got = fencedBlocks('hola\n```ts\n  a\n\n  b\n```\nfin')!;
    expect(got.map((b) => [b.type, b.text])).toEqual([['p', 'hola'], ['code', '  a\n\n  b'], ['p', 'fin']]);
    expect(fencedBlocks('a\nb')).toBeNull();
  });

  it('reconoce lo copiado de un editor o de un <pre>', () => {
    expect(comesFromCode(clip({ 'vscode-editor-data': '{"mode":"typescript"}' }))).toBe(true);
    expect(comesFromCode(clip({ 'vscode-editor-data': '{"mode":"markdown"}' }))).toBe(false);
    expect(comesFromCode(clip({ 'text/html': '<pre><code>a\nb</code></pre>' }))).toBe(true);
    expect(comesFromCode(clip({ 'text/html': '<p>texto</p><pre>a</pre>' }))).toBe(false);
    expect(comesFromCode(clip({}))).toBe(false);
  });

  it('entra donde está el cursor y reemplaza un párrafo vacío', () => {
    const code = newBlock('code', 'a\nb');
    const empty = insertBlocks([newBlock('p', '')], 0, '', '', [code])!;
    expect(empty.blocks.map((b) => b.type)).toEqual(['code', 'p']);
    expect(empty.caret).toEqual({ index: 0, pos: 3 });
    const mid = insertBlocks([newBlock('p', 'xy')], 0, 'x', 'y', [code])!;
    expect(mid.blocks.map((b) => b.text)).toEqual(['x', 'a\nb', 'y']);
  });
});

describe('código en atajos y Markdown', () => {
  it('``` al inicio de un párrafo lo vuelve código', () => {
    expect(applyShortcut('```', 3)).toEqual({ type: 'code', text: '' });
    expect(applyShortcut('```<b>a</b>', 3)).toEqual({ type: 'code', text: 'a' });
  });

  it('exporta el código tal cual, con una cerca más larga si hace falta', () => {
    expect(blocksToMarkdown([newBlock('code', '  a\n\n  b')])).toBe('```\n  a\n\n  b\n```');
    expect(blocksToMarkdown([newBlock('code', '```\na')])).toBe('````\n```\na\n````');
  });
});

describe('saltos con Mayús + Enter', () => {
  it('se conservan al pintar y leer, también al final y con formato', () => {
    for (const html of ['a\nb', 'a\n', '\n', '<b>a\nb</b>', '<b>a\n</b>', 'a\n\n<i>b</i>', '']) {
      const d = el('');
      paintRich(d, html);
      expect(readRich(d)).toBe(html);
    }
    expect(readRich(el('a\n<br>'))).toBe('a\n');
    expect(readRich(el('<br>'))).toBe('');
    expect(trimBreak('<b>\n</b>')).toBe('');
  });

  it('en Markdown siguen dentro de su bloque', () => {
    const md = (type: 'p' | 'ul' | 'ol' | 'quote' | 'h1') => blocksToMarkdown([newBlock(type, 'a\nb')]);
    expect(md('p')).toBe('a  \nb');
    expect(md('ul')).toBe('- a  \n  b');
    expect(md('ol')).toBe('1. a  \n   b');
    expect(md('quote')).toBe('> a  \n> b');
    expect(md('h1')).toBe('# a b');
    expect(blocksToMarkdown([{ ...newBlock('table'), rows: [['a\nb']] }])).toContain('| a<br>b |');
  });
});
