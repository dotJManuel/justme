import { describe, expect, it } from 'vitest';
import { bleed } from './notas.bleed';

describe('tablas que rebasan la columna', () => {
  it('si cabe, no se mueve', () => {
    expect(bleed(600, 300, 700, 1400)).toBeNull();
  });

  it('crece primero hacia la derecha', () => {
    expect(bleed(900, 300, 700, 1400)).toEqual({ width: 900, shift: 0 });
  });

  it('si no alcanza, también hacia la izquierda, hasta llenar el espacio', () => {
    expect(bleed(1200, 300, 700, 1400)).toEqual({ width: 1200, shift: 116 });
    expect(bleed(5000, 300, 700, 1400)).toEqual({ width: 1348, shift: 264 });
  });

  it('sin espacio de sobra se queda en la columna', () => {
    expect(bleed(2000, 36, 700, 752)).toBeNull();
  });
});
