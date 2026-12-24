// Docs (tabla `notes`). Las funciones note_save y note_trash de la base usan auth.uid(), que aquí no existe, así que
// se escribe directo en la tabla respetando lo mismo que ellas: no tocar un doc que alguien está editando, y
// "eliminar" es mandar a la papelera. Aquí NO hay forma de borrar para siempre ni de vaciar la papelera.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type Block, blocksToText, plain } from '../logic.ts';
import { markdownToBlocks } from '../markdown.ts';
import { ADD, CHANGE, type Context, READ, UserError, allRows, check, guard, inOrder, localDay, mine, reply } from '../shared.ts';

interface Note {
  id: string;
  title: string;
  content: (Block & { id: string })[];
  parent_id: string | null;
  sort_order: number;
  lock_holder: string | null;
  lock_until: string | null;
  deleted_at: string | null;
  updated_at: string;
}

const COLS = 'id, title, content, parent_id, sort_order, lock_holder, lock_until, deleted_at, updated_at';
const MAX_BLOCKS = 2000;
const MAX_TEXT = 100_000;

const locked = (n: Note) => !!n.lock_holder && !!n.lock_until && Date.parse(n.lock_until) > Date.now();
const LOCKED =
  'Ese doc se está editando ahora en la app. Cierra el editor (o espera un minuto) y vuelve a intentarlo. No se cambió nada.';
const MISSING = 'No existe ese doc (o está en la papelera). Búscalo con search_docs.';

export function registerDocs(server: McpServer, ctx: Context) {
  /** Los docs que no están en la papelera. */
  const live = async () => (await allRows<Note>(ctx, 'notes', COLS, 'id')).filter((n) => !n.deleted_at);

  async function one(id: string): Promise<Note> {
    const note = check<Note | null>(await mine(ctx, 'notes', COLS).eq('id', id).is('deleted_at', null).maybeSingle());
    if (!note) throw new UserError(MISSING);
    return note;
  }

  server.registerTool(
    'search_docs',
    {
      title: 'Buscar en mis docs',
      description:
        'Busca en los docs (notas) de JustMe por título y contenido. Sin texto, lista los más recientes. ' +
        'Devuelve el id de cada uno para usarlo con las otras herramientas de docs.',
      inputSchema: z.object({ query: z.string().max(200).default('') }),
      annotations: READ,
    },
    ({ query }) =>
      guard(async () => {
        const q = plain(query);
        const hits = (await live())
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
          .map((n) => ({ n, body: blocksToText(n.content) }))
          .filter(({ n, body }) => !q || plain(`${n.title}\n${body}`).includes(q));
        return reply({
          found: hits.length,
          docs: hits.slice(0, 20).map(({ n, body }) => {
            // Un fragmento alrededor de la coincidencia (aproximado: los acentos pueden recorrerlo un poco).
            const at = Math.max(0, plain(body).indexOf(q) - 60);
            return {
              id: n.id,
              title: n.title || 'Sin título',
              parent_id: n.parent_id,
              updated: localDay(ctx, n.updated_at),
              snippet: body.slice(at, at + 200),
            };
          }),
        });
      }),
  );

  server.registerTool(
    'get_doc',
    {
      title: 'Leer un doc',
      description:
        'Contenido de un doc de JustMe y sus subpáginas. Con include_block_ids=true devuelve cada bloque con su id, ' +
        'necesario para cambiar solo una parte con update_doc.',
      inputSchema: z.object({ id: z.uuid(), include_block_ids: z.boolean().default(false) }),
      annotations: READ,
    },
    ({ id, include_block_ids }) =>
      guard(async () => {
        const note = await one(id);
        const children = (await live())
          .filter((n) => n.parent_id === id)
          .map((n) => ({ id: n.id, title: n.title || 'Sin título' }));
        const text = blocksToText(note.content);
        return reply({
          id,
          title: note.title || 'Sin título',
          subpages: children,
          ...(include_block_ids
            ? { blocks: note.content.map((b) => ({ id: b.id, type: b.type, markdown: blocksToText([b]) })) }
            : { content: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n[… doc recortado]` : text }),
        });
      }),
  );

  server.registerTool(
    'create_doc',
    {
      title: 'Crear un doc',
      description:
        'Crea un doc en JustMe. El contenido va en Markdown (títulos, listas, tareas "- [ ]", citas, código, tablas). ' +
        'Con parent_id queda como subpágina.',
      inputSchema: z.object({
        title: z.string().min(1).max(200),
        content: z.string().max(MAX_TEXT).default(''),
        parent_id: z.uuid().optional(),
      }),
      annotations: ADD,
    },
    ({ title, content, parent_id }) =>
      guard(() =>
        inOrder(async () => {
          const notes = await live();
          if (parent_id && !notes.some((n) => n.id === parent_id)) throw new UserError(MISSING);
          const blocks = markdownToBlocks(content);
          if (blocks.length > MAX_BLOCKS) throw new UserError('El contenido es demasiado largo para un solo doc.');
          const last = notes
            .filter((n) => n.parent_id === (parent_id ?? null))
            .reduce((m, n) => Math.max(m, n.sort_order), -1);
          const row = check<{ id: string }>(
            await ctx.db
              .from('notes')
              .insert({
                user_id: ctx.userId,
                title,
                content: blocks.length ? blocks : [{ id: crypto.randomUUID(), type: 'p', text: '' }],
                parent_id: parent_id ?? null,
                sort_order: last + 1,
              })
              .select('id')
              .single(),
          );
          return reply({ created: { id: row.id, title } });
        }),
      ),
  );

  server.registerTool(
    'update_doc',
    {
      title: 'Editar un doc',
      description:
        'Edita un doc. Opciones: title (renombrar); append (agregar Markdown al final); edits (cambiar bloques ' +
        'concretos: los ids salen de get_doc con include_block_ids=true; markdown vacío quita el bloque); ' +
        'replace_content (reemplazar TODO el contenido; no hay deshacer, úsalo solo si te lo piden). ' +
        'No combines replace_content con edits.',
      inputSchema: z.object({
        id: z.uuid(),
        title: z.string().min(1).max(200).optional(),
        append: z.string().max(MAX_TEXT).optional(),
        edits: z.array(z.object({ block_id: z.string(), markdown: z.string().max(MAX_TEXT) })).max(200).optional(),
        replace_content: z.string().max(MAX_TEXT).optional(),
      }),
      annotations: CHANGE,
    },
    ({ id, title, append, edits, replace_content }) =>
      guard(() =>
        inOrder(async () => {
          if (title === undefined && !append && !edits?.length && replace_content === undefined) {
            throw new UserError('Di qué cambiar: title, append, edits o replace_content.');
          }
          if (edits?.length && replace_content !== undefined) {
            throw new UserError('Usa edits o replace_content, no los dos. No se cambió nada.');
          }
          const note = await one(id);
          if (locked(note)) throw new UserError(LOCKED);

          /** Imágenes y enlaces a subpáginas no se pueden escribir en Markdown: aquí no se tocan. */
          const fixed = (b: Block) => b.type === 'image' || b.type === 'page';
          let blocks = note.content;
          if (replace_content !== undefined) {
            if (blocks.some(fixed)) {
              throw new UserError(
                'El doc tiene imágenes o subpáginas y reemplazarlo las quitaría. Usa edits o append. No se cambió nada.',
              );
            }
            blocks = markdownToBlocks(replace_content);
          }
          for (const edit of edits ?? []) {
            const at = blocks.findIndex((b) => b.id === edit.block_id);
            if (at < 0) throw new UserError(`No existe el bloque ${edit.block_id}. No se cambió nada.`);
            if (fixed(blocks[at])) throw new UserError('Las imágenes y subpáginas se cambian en la app. No se cambió nada.');
            const next = markdownToBlocks(edit.markdown);
            if (next.length) next[0].id = blocks[at].id;
            // Una llamada conserva su forma (en Markdown se lee como cita).
            if (blocks[at].type === 'callout' && next[0]?.type === 'quote') {
              const icon = blocks[at].icon ?? '💡';
              next[0] = { ...next[0], type: 'callout', icon, text: next[0].text.replace(icon, '').trim() };
            }
            blocks = [...blocks.slice(0, at), ...next, ...blocks.slice(at + 1)];
          }
          if (append) blocks = [...blocks, ...markdownToBlocks(append)];
          if (blocks.length > MAX_BLOCKS) throw new UserError('El doc quedaría demasiado largo. No se cambió nada.');
          if (!blocks.length) blocks = [{ id: crypto.randomUUID(), type: 'p', text: '' }];

          // Solo se guarda si nadie tomó el doc ni lo cambió desde que se leyó.
          const result = await ctx.db
            .from('notes')
            .update({ title: title ?? note.title, content: blocks, updated_at: new Date().toISOString() })
            .eq('user_id', ctx.userId)
            .eq('id', id)
            .eq('updated_at', note.updated_at)
            .or(`lock_until.is.null,lock_until.lt.${new Date().toISOString()}`)
            .select('id');
          // La base rechaza cambiar un doc con «Bloquear edición».
          if (result.error?.message.includes('page_locked')) {
            throw new UserError('Ese doc tiene la edición bloqueada. Desbloquéalo en la app para cambiarlo. No se cambió nada.');
          }
          const saved = check<{ id: string }[]>(result);
          if (!saved.length) throw new UserError('El doc cambió o se abrió en el editor mientras tanto. No se cambió nada.');
          return reply({ updated: { id, title: title ?? note.title } });
        }),
      ),
  );

  server.registerTool(
    'delete_doc',
    {
      title: 'Mandar un doc a la papelera',
      description:
        'Manda un doc y sus subpáginas a la papelera de JustMe. Se puede restaurar desde la app; pasados 30 días en la ' +
        'papelera la app los borra. Confirma con el usuario antes de usarla.',
      inputSchema: z.object({ id: z.uuid() }),
      annotations: CHANGE,
    },
    ({ id }) =>
      guard(() =>
        inOrder(async () => {
          const notes = await live();
          const root = notes.find((n) => n.id === id);
          if (!root) throw new UserError(MISSING);
          const family = [root];
          for (let i = 0; i < family.length; i++) family.push(...notes.filter((n) => n.parent_id === family[i].id));
          if (family.some(locked)) throw new UserError(LOCKED);
          // La misma marca para todos: así "restaurar" en la app sabe que se fueron juntos.
          check(
            await ctx.db
              .from('notes')
              .update({ deleted_at: new Date().toISOString(), pin_order: null, lock_holder: null, lock_until: null })
              .eq('user_id', ctx.userId)
              .in('id', family.map((n) => n.id))
              .is('deleted_at', null),
          );
          return reply({ moved_to_trash: family.map((n) => n.title || 'Sin título') });
        }),
      ),
  );
}
