import { describe, expect, test } from '@jest/globals';
import { Rational } from '../dist/shared/rational.js';
import {
  aggregate,
  distribute,
  project,
} from '../dist/shopping/domain/projection.js';
import { formatAmount, renderText } from '../dist/shopping/domain/render.js';
import { renderPdf } from '../dist/shopping/infrastructure/pdf.js';

const r = (x) => Rational.parse(x);
const info = new Map([
  [
    'arroz',
    {
      name: 'Arroz largo fino',
      category: 'almacen',
      categoryLabel: 'Almacén',
      perishable: false,
      edibleFraction: null,
      yield: r('2.5'),
    },
  ],
  [
    'papa',
    {
      name: 'Papa',
      category: 'verduleria',
      categoryLabel: 'Verdulería',
      perishable: true,
      edibleFraction: r('0.8'),
      yield: null,
    },
  ],
  [
    'aceite',
    {
      name: 'Aceite de girasol',
      category: 'almacen',
      categoryLabel: 'Almacén',
      perishable: false,
      edibleFraction: null,
      yield: null,
    },
  ],
]);
const line = (week, ingredientId, quantity, unit = 'G', state = 'RAW') => ({
  week,
  month: '2027-03',
  ingredientId,
  quantity: r(quantity),
  unit,
  state,
});

describe('consolidación de compras (F7.1)', () => {
  test('con densidad documentada el volumen y la masa son compatibles', () => {
    const foods = new Map(info);
    foods.set('aceite', {
      ...info.get('aceite'),
      factors: [
        {
          kind: 'DENSITY',
          fromState: 'RAW',
          toState: 'RAW',
          value: r('0.8'),
        },
      ],
    });
    const rows = aggregate(
      [line(0, 'aceite', '100', 'ML'), line(0, 'aceite', '20')],
      foods,
    );
    expect(rows.map((v) => [v.unit, v.required.toDecimal()])).toEqual([
      ['G', '100'],
    ]);
  });
  test('marcar un tercio con la precisión de compra deja pendiente cero', () => {
    const totals = aggregate(
      [{ ...line(0, 'arroz', '1'), quantity: Rational.of(1n, 3n) }],
      info,
    );
    const [row] = project(
      totals,
      new Map([['0|arroz|G|RAW|2027-03', r('0.333333')]]),
      info,
      { period: 'plan' },
    );
    expect(row.pending.isPositive()).toBe(false);
  });
  test('200 + 300 + 500 g del mismo arroz crudo suman 1 kg', () => {
    const totals = aggregate(
      [
        line(0, 'arroz', '200'),
        line(0, 'arroz', '0.3', 'KG'),
        line(0, 'arroz', '500'),
      ],
      info,
    );
    expect(totals).toHaveLength(1);
    expect(totals[0]).toMatchObject({
      ingredientId: 'arroz',
      unit: 'G',
      state: 'RAW',
      ediblePortionOnly: true,
    });
    expect(totals[0].required.toDecimal()).toBe('1000');
    expect(formatAmount('G', totals[0].required)).toBe('1 kg');
  });
  test('nunca suma unidades ni estados incompatibles', () => {
    const totals = aggregate(
      [
        line(0, 'aceite', '30', 'ML'),
        line(0, 'aceite', '0.5', 'L'),
        line(0, 'aceite', '2', 'UNIT'),
        line(0, 'aceite', '10', 'G'),
      ],
      info,
    );
    expect(totals.map((t) => [t.unit, t.required.toDecimal()])).toEqual([
      ['G', '10'],
      ['ML', '530'],
      ['UNIT', '2'],
    ]);
  });
  test('cocido pasa a crudo con rendimiento; sin factor queda separado', () => {
    const totals = aggregate(
      [
        line(0, 'arroz', '250', 'G', 'COOKED'),
        line(0, 'aceite', '20', 'G', 'COOKED'),
      ],
      info,
    );
    expect(totals.find((t) => t.ingredientId === 'arroz')).toMatchObject({
      state: 'RAW',
    });
    expect(
      totals.find((t) => t.ingredientId === 'arroz').required.toDecimal(),
    ).toBe('100');
    expect(totals.find((t) => t.ingredientId === 'aceite')).toMatchObject({
      state: 'COOKED',
    });
  });
  test('compra = comestible / fracción comestible', () => {
    const [papa] = aggregate([line(0, 'papa', '400')], info);
    expect(papa.required.toDecimal()).toBe('500');
    expect(papa.ediblePortionOnly).toBe(false);
  });
});

describe('períodos, perecederos y comprado (F7.2)', () => {
  const totals = aggregate(
    [
      line(0, 'arroz', '500'),
      line(1, 'arroz', '700'),
      line(0, 'papa', '400'),
      line(1, 'papa', '800'),
    ],
    info,
  );
  const purchased = new Map([['1|arroz|G|RAW|2027-03', r('1000')]]);
  test('la semana muestra sólo su requerido y su saldo', () => {
    const rows = project(totals, purchased, info, { period: 'week', week: 1 });
    expect(
      rows.map((x) => [
        x.ingredientId,
        x.required.toDecimal(),
        x.purchased.toDecimal(),
        x.pending.toDecimal(),
      ]),
    ).toEqual([
      ['arroz', '700', '1000', '0'],
      ['papa', '1000', '0', '1000'],
    ]);
  });
  test('el plan consolida no perecederos y separa perecederos por semana', () => {
    const rows = project(totals, purchased, info, { period: 'plan' });
    expect(
      rows.map((x) => [
        x.ingredientId,
        x.week,
        x.required.toDecimal(),
        x.pending.toDecimal(),
      ]),
    ).toEqual([
      // Saldo por semana: lo comprado de más en la semana 2 no cubre la 1.
      ['arroz', null, '1200', '500'],
      ['papa', 0, '500', '500'],
      ['papa', 1, '1000', '1000'],
    ]);
  });
  test('si el requerido pasa de 1 a 1,2 kg quedan 200 g pendientes', () => {
    const more = aggregate([line(0, 'arroz', '1200')], info);
    const [row] = project(
      more,
      new Map([['0|arroz|G|RAW|2027-03', r('1000')]]),
      info,
      {
        period: 'week',
        week: 0,
      },
    );
    expect(formatAmount('G', row.pending)).toBe('200 g');
  });
  test('una marca consolidada se reparte en orden cronológico', () => {
    const weeks = [
      { week: 0, month: '2027-03', required: r('500') },
      { week: 1, month: '2027-03', required: r('700') },
    ];
    expect(
      distribute(r('600'), weeks).map(([w, q]) => [w.week, q.toDecimal()]),
    ).toEqual([
      [0, '500'],
      [1, '100'],
    ]);
    expect(
      distribute(r('1500'), weeks).map(([w, q]) => [w.week, q.toDecimal()]),
    ).toEqual([
      [0, '500'],
      [1, '1000'],
    ]);
    expect(distribute(r('0'), weeks).map(([, q]) => q.toDecimal())).toEqual([
      '0',
      '0',
    ]);
  });
});

describe('texto y PDF desde la misma proyección (F7.3)', () => {
  const totals = aggregate(
    [
      line(0, 'arroz', '1250'),
      line(0, 'papa', '400'),
      line(0, 'aceite', '30', 'ML'),
    ],
    info,
  );
  const rows = project(
    totals,
    new Map([['0|papa|G|RAW|2027-03', r('200')]]),
    info,
    {
      period: 'week',
      week: 0,
    },
  );
  const list = {
    title: 'Lista de compras',
    subtitle: 'Semana del 1 al 7 de marzo',
    rows,
    show: 'pending',
    period: 'week',
  };
  test('formatea con coma decimal y unidades argentinas', () => {
    expect(formatAmount('G', r('1250'))).toBe('1,25 kg');
    expect(formatAmount('G', r('12.5'))).toBe('12,5 g');
    expect(formatAmount('ML', r('1500'))).toBe('1,5 l');
    expect(formatAmount('UNIT', r('1'))).toBe('1 unidad');
    expect(formatAmount('UNIT', r('2.5'))).toBe('2,5 unidades');
  });
  test('el texto agrupa por rubro y muestra lo pendiente', () => {
    expect(renderText(list)).toBe(
      [
        '*Lista de compras*',
        'Semana del 1 al 7 de marzo',
        '',
        '*Almacén*',
        '• Aceite de girasol: 30 ml',
        '• Arroz largo fino: 1,25 kg (porción comestible)',
        '',
        '*Verdulería*',
        '• Papa: 300 g',
      ].join('\n'),
    );
  });
  test('el PDF conserva un nombre largo y su cantidad en renglones visibles', () => {
    const name = 'W'.repeat(120);
    const pdf = renderPdf({ ...list, rows: [{ ...rows[0], name }] }).toString(
      'latin1',
    );
    const lines = [...pdf.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map(
      (m) => m[1],
    );
    expect(lines.join('').replaceAll(' ', '')).toContain(name + ':30ml');
    expect(lines.every((l) => !l.includes('W'.repeat(50)))).toBe(true);
  });
  test('el PDF es válido y contiene exactamente las líneas del texto (AC-015)', () => {
    const pdf = renderPdf(list);
    const text = pdf.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    // Cada entrada de la tabla xref apunta a su objeto.
    const at = text.lastIndexOf('\nxref\n') + 1;
    const xref = text.slice(at);
    const offsets = [...xref.matchAll(/^(\d{10}) 00000 n/gm)].map((m) =>
      Number(m[1]),
    );
    expect(offsets.length).toBeGreaterThanOrEqual(5);
    offsets.forEach((offset, i) =>
      expect(text.startsWith(i + 1 + ' 0 obj', offset)).toBe(true),
    );
    expect(Number(/startxref\n(\d+)/.exec(text)[1])).toBe(at);
    const shown = [...text.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((m) =>
      m[1].replace(/\\([()\\])/g, '$1'),
    );
    const expected = renderText(list)
      .split('\n')
      .filter(Boolean)
      .map((l) => l.replace(/\*/g, '').replace('• ', '- '));
    expect(shown).toEqual(expected);
  });
});
