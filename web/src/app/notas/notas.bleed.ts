import { DestroyRef, Directive, ElementRef, afterNextRender, effect, inject, input } from '@angular/core';

/** Desde este ancho de ventana el asa del bloque está a la izquierda y hay margen que aprovechar. */
const MIN_WINDOW = 1024;
/** Margen que se deja a la izquierda (para el asa del bloque) y a la derecha del espacio disponible. */
const LEFT_GUTTER = 36;
const RIGHT_GUTTER = 16;

/**
 * Cuánto ensanchar un elemento que no cabe en la columna del texto, como las tablas en Notion: crece primero hacia la
 * derecha y, si no alcanza, también hacia la izquierda. `left` y `column` son dónde empieza y cuánto mide la columna dentro
 * del espacio disponible (`area`). null = cabe, o no hay espacio de sobra.
 */
export function bleed(need: number, left: number, column: number, area: number): { width: number; shift: number } | null {
  const width = Math.min(need, area - LEFT_GUTTER - RIGHT_GUTTER);
  if (need <= column + 1 || width <= column) return null;
  return { width: Math.round(width), shift: Math.round(Math.max(0, left + width - (area - RIGHT_GUTTER))) };
}

/**
 * `[appBleed]="ancho que necesita el contenido"`: cuando no cabe en la columna, el elemento la rebasa y usa el espacio de la
 * pantalla; si aun así no cabe, se desplaza de lado. En `--bleed` (en el bloque) queda cuánto se salió por la izquierda.
 */
@Directive({ selector: '[appBleed]' })
export class Bleed {
  readonly appBleed = input.required<number>();
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private frame = 0;

  constructor() {
    const destroy = inject(DestroyRef);
    effect(() => {
      this.appBleed();
      this.schedule();
    });
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(() => this.schedule());
      const area = this.area();
      if (area) ro.observe(area);
      if (this.el.parentElement) ro.observe(this.el.parentElement);
      destroy.onDestroy(() => ro.disconnect());
    });
    destroy.onDestroy(() => cancelAnimationFrame(this.frame));
  }

  private area(): HTMLElement | null {
    return this.el.closest('.page')?.parentElement ?? null;
  }

  private schedule() {
    if (typeof requestAnimationFrame === 'undefined') return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.apply());
  }

  private apply() {
    const wrap = this.el.parentElement;
    const area = this.area();
    const block = this.el.closest<HTMLElement>('.blk');
    if (!wrap || !area) return;
    const style = getComputedStyle(this.el);
    const need = this.appBleed() + (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const w = wrap.getBoundingClientRect();
    const a = area.getBoundingClientRect();
    const out = window.innerWidth >= MIN_WINDOW ? bleed(need, w.left - a.left, w.width, a.width) : null;
    this.el.style.width = out ? `${out.width}px` : '';
    this.el.style.marginLeft = out ? `${-out.shift}px` : '';
    block?.style.setProperty('--bleed', `${out?.shift ?? 0}px`);
  }
}
