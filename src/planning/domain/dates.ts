/** Fechas civiles YYYY-MM-DD. La aritmética usa UTC para no depender del huso del servidor. */
const DAY = 86_400_000;
const parse = (date: string) => Date.parse(date + 'T00:00:00Z');

export function isCivilDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const time = parse(text);
  return (
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === text
  );
}
export function addDays(date: string, days: number): string {
  return new Date(parse(date) + days * DAY).toISOString().slice(0, 10);
}
export function daysBetween(from: string, to: string): number {
  return Math.round((parse(to) - parse(from)) / DAY);
}
/** Fecha civil actual en una zona IANA. */
export function today(now: Date, timeZone: string): string {
  // en-CA formatea como YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
