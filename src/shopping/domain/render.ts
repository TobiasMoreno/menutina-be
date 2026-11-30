import { Rational } from '../../shared/rational.js';
import type { ShoppingRow, UnitKind } from './projection.js';

const THOUSAND = Rational.int(1000);
/** Decimal con coma argentina y sin ceros finales. Redondea sólo para mostrar. */
const comma = (value: Rational, decimals: number) =>
  value.toDecimal(decimals).replace('.', ',');

/** g o kg, ml o l, y unidades, con coma decimal. */
export function formatAmount(unit: UnitKind, amount: Rational): string {
  if (unit === 'UNIT') {
    const text = comma(amount, 2);
    return text + (text === '1' ? ' unidad' : ' unidades');
  }
  const big = amount.compare(THOUSAND) >= 0;
  if (unit === 'G')
    return big
      ? comma(amount.div(THOUSAND), 3) + ' kg'
      : comma(amount, 1) + ' g';
  return big ? comma(amount.div(THOUSAND), 3) + ' l' : comma(amount, 1) + ' ml';
}

export interface RenderableList {
  title: string;
  subtitle: string;
  rows: ShoppingRow[];
  /** pending: sólo lo que falta comprar. all: también lo ya comprado. */
  show: 'pending' | 'all';
  /** En la vista del plan los perecederos llevan su semana. */
  period: 'week' | 'month' | 'plan';
}
export interface RenderedSection {
  label: string;
  lines: string[];
}

/** Texto de cada línea; la misma función alimenta WhatsApp y PDF. */
function lineText(
  row: ShoppingRow,
  show: 'pending' | 'all',
  period: 'week' | 'month' | 'plan',
): string | null {
  const done = !row.pending.isPositive();
  if (show === 'pending' && done) return null;
  const amount = formatAmount(
    row.unit,
    show === 'pending' ? row.pending : row.required,
  );
  const notes = [
    period !== 'week' && row.week !== null && row.perishable
      ? 'semana ' + (row.week + 1)
      : null,
    row.state === 'COOKED' ? 'cocido' : null,
    row.ediblePortionOnly ? 'porción comestible' : null,
    show === 'all' && row.purchased.isPositive()
      ? done
        ? row.purchased.equals(row.required)
          ? 'comprado'
          : 'ya compraste ' + formatAmount(row.unit, row.purchased)
        : 'falta ' + formatAmount(row.unit, row.pending)
      : null,
  ].filter(Boolean);
  return (
    row.name +
    ': ' +
    amount +
    (notes.length ? ' (' + notes.join(', ') + ')' : '')
  );
}

/** Secciones por rubro en el orden de la proyección. */
export function sections(list: RenderableList): RenderedSection[] {
  const result: RenderedSection[] = [];
  for (const row of list.rows) {
    const text = lineText(row, list.show, list.period);
    if (!text) continue;
    const last = result.at(-1);
    if (last?.label === row.categoryLabel) last.lines.push(text);
    else result.push({ label: row.categoryLabel, lines: [text] });
  }
  return result;
}

/** Texto para compartir por WhatsApp: negritas con asteriscos y viñetas. */
export function renderText(list: RenderableList): string {
  const body = sections(list);
  const lines = ['*' + list.title + '*', list.subtitle];
  if (!body.length) lines.push('', 'No queda nada por comprar.');
  for (const s of body)
    lines.push('', '*' + s.label + '*', ...s.lines.map((l) => '• ' + l));
  return lines.join('\n');
}
