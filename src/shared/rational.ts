const DECIMAL = /^-?\d{1,12}(\.\d{1,12})?$/;
const gcd = (a: bigint, b: bigint): bigint => {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a;
};

/**
 * Fracción exacta para cantidades y nutrientes. Las operaciones no pierden precisión;
 * el redondeo ocurre sólo al presentar (toDecimal).
 */
export class Rational {
  private constructor(
    readonly num: bigint,
    readonly den: bigint,
  ) {}

  static of(num: bigint, den: bigint = 1n): Rational {
    if (den === 0n) throw new RangeError('División por cero.');
    if (den < 0n) [num, den] = [-num, -den];
    const g = gcd(num, den) || 1n;
    return new Rational(num / g, den / g);
  }
  static int(value: number): Rational {
    if (!Number.isSafeInteger(value)) throw new RangeError('Entero inválido.');
    return Rational.of(BigInt(value));
  }
  /** Sólo texto decimal con punto: evita la imprecisión binaria de number. */
  static parse(text: string): Rational {
    if (!DECIMAL.test(text)) throw new RangeError('Decimal inválido.');
    const negative = text.startsWith('-');
    const [whole = '0', fraction = ''] = text.replace('-', '').split('.');
    const num = BigInt(whole + fraction) * (negative ? -1n : 1n);
    return Rational.of(num, 10n ** BigInt(fraction.length));
  }
  static isDecimal(
    text: string,
    maxDecimals: number,
    maxIntegerDigits: number,
  ) {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
    return Boolean(
      match &&
      (match[1] as string).length <= maxIntegerDigits &&
      (match[2] ?? '').length <= maxDecimals,
    );
  }

  add(o: Rational) {
    return Rational.of(this.num * o.den + o.num * this.den, this.den * o.den);
  }
  sub(o: Rational) {
    return Rational.of(this.num * o.den - o.num * this.den, this.den * o.den);
  }
  mul(o: Rational) {
    return Rational.of(this.num * o.num, this.den * o.den);
  }
  div(o: Rational) {
    if (o.num === 0n) throw new RangeError('División por cero.');
    return Rational.of(this.num * o.den, this.den * o.num);
  }
  compare(o: Rational): number {
    const diff = this.num * o.den - o.num * this.den;
    return diff === 0n ? 0 : diff > 0n ? 1 : -1;
  }
  isPositive() {
    return this.num > 0n;
  }
  equals(o: Rational) {
    return this.compare(o) === 0;
  }

  /** Ajusta una cantidad a la escala persistida, con el mismo redondeo que toDecimal. */
  rounded(scale: number) {
    const factor = 10n ** BigInt(scale);
    const scaled = this.scaledMagnitude(factor);
    return Rational.of(this.num < 0n ? -scaled : scaled, factor);
  }

  private scaledMagnitude(factor: bigint) {
    const abs = this.num < 0n ? -this.num : this.num;
    return (abs * factor * 2n + this.den) / (this.den * 2n);
  }

  /** Decimal con hasta `scale` decimales, redondeo half-up y sin ceros finales. */
  toDecimal(scale = 6): string {
    const negative = this.num < 0n;
    const factor = 10n ** BigInt(scale);
    const scaled = this.scaledMagnitude(factor);
    const whole = scaled / factor;
    const fraction = (scaled % factor)
      .toString()
      .padStart(scale, '0')
      .replace(/0+$/, '');
    const text = fraction ? whole + '.' + fraction : whole.toString();
    return negative && scaled !== 0n ? '-' + text : text;
  }
}
