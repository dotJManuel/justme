import { describe, expect, it } from 'vitest';
import { MAX_COL_WIDTH, MIN_COL_WIDTH, parseBlocks, serializeBlocks, tableMoveCol, tableMoveRow } from './notas.blocks';

const rows = [
  ['a', 'b', 'c'],
  ['1', '2', '3'],
];

describe('tablas: mover y anchos', () => {
  it('mueve filas y columnas, y no hace nada fuera de rango', () => {
    expect(tableMoveRow(rows, 1, 0)).toEqual([rows[1], rows[0]]);
    expect(tableMoveCol(rows, 0, 2)).toEqual([
      ['b', 'c', 'a'],
      ['2', '3', '1'],
    ]);
    expect(tableMoveCol(rows, 0, 3)).toBe(rows);
    expect(tableMoveRow(rows, -1, 0)).toBe(rows);
  });

  it('guarda los anchos dentro de sus límites y solo si hay uno por columna', () => {
    const table = (widths: unknown) => serializeBlocks(parseBlocks([{ id: 't', type: 'table', rows, widths }]))[0];
    expect(table([10, 150.4, 5000]).widths).toEqual([MIN_COL_WIDTH, 150, MAX_COL_WIDTH]);
    expect(table([100, 100]).widths).toBeUndefined();
    expect(table(['100', 1, 2]).widths).toBeUndefined();
  });
});
