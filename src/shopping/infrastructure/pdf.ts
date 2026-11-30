import { sections, type RenderableList } from '../domain/render.js';

/**
 * PDF 1.4 mínimo de texto: Helvetica estándar con WinAnsiEncoding (cubre tildes, ñ y ü),
 * A4, sin compresión ni fuentes embebidas. Usa las mismas secciones que el texto para
 * WhatsApp, así ambas salidas coinciden (AC-015).
 */
const PAGE = { width: 595, height: 842, margin: 56 };
const LEADING = { title: 26, subtitle: 22, heading: 22, line: 16 };

/** Caracteres fuera de Latin-1 se reemplazan; los delimitadores se escapan. */
const pdfString = (text: string) =>
  '(' +
  text
    .replace(/[•–—]/g, '-')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
    .replace(/[\\()]/g, '\\$&') +
  ')';

interface Op {
  size: number;
  font: 'F1' | 'F2';
  text: string;
  leading: number;
  indent: number;
}

/** Cotas superiores de ancho de Helvetica. También divide nombres sin espacios. */
function wrap(op: Op): string[] {
  const width = PAGE.width - 2 * PAGE.margin - op.indent;
  const lines: string[] = [];
  let rest = op.text;
  while (rest) {
    let used = 0;
    let end = 0;
    for (const char of rest) {
      const em =
        char === ' '
          ? 0.28
          : /[a-záéíóúüñ0-9]/.test(char) && !'mw'.includes(char)
            ? 0.67
            : 1.04;
      used += em * op.size;
      if (used > width) break;
      end += char.length;
    }
    const space = rest.lastIndexOf(' ', end);
    if (end < rest.length && space > 0) end = space;
    lines.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  return lines;
}

export function renderPdf(list: RenderableList): Buffer {
  const ops: Op[] = [
    {
      size: 18,
      font: 'F2',
      text: list.title,
      leading: LEADING.title,
      indent: 0,
    },
    {
      size: 11,
      font: 'F1',
      text: list.subtitle,
      leading: LEADING.subtitle,
      indent: 0,
    },
  ];
  const body = sections(list);
  if (!body.length)
    ops.push({
      size: 11,
      font: 'F1',
      text: 'No queda nada por comprar.',
      leading: LEADING.line,
      indent: 0,
    });
  for (const s of body) {
    ops.push({
      size: 13,
      font: 'F2',
      text: s.label,
      leading: LEADING.heading,
      indent: 0,
    });
    for (const line of s.lines)
      ops.push({
        size: 11,
        font: 'F1',
        text: '- ' + line,
        leading: LEADING.line,
        indent: 12,
      });
  }
  // Paginación por altura disponible.
  const pages: string[][] = [[]];
  let y = PAGE.height - PAGE.margin;
  for (const op of ops) {
    for (const line of wrap(op)) {
      const nextLine =
        op.leading === LEADING.heading && op.font === 'F2' ? LEADING.line : 0;
      if (y - op.leading - nextLine < PAGE.margin) {
        pages.push([]);
        y = PAGE.height - PAGE.margin;
      }
      y -= op.leading;
      (pages.at(-1) as string[]).push(
        `BT /${op.font} ${op.size} Tf ${PAGE.margin + op.indent} ${y} Td ${pdfString(line)} Tj ET`,
      );
    }
  }

  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // Pages: se completa al conocer los hijos.
  add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  );
  const kids: number[] = [];
  for (const content of pages) {
    const stream = content.join('\n');
    const contentId = add(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    );
    kids.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] ` +
          `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`,
      ),
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('') +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
