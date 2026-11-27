/**
 * 有理数（精确分数）运算，对应 Python fractions.Fraction 的移植。
 * 金额与比率全程用分数表达，避免浮点误差导致整件销量多取一件。
 */

function gcd(a: bigint, b: bigint): bigint {
  while (b) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a < 0n ? -a : a;
}

/** 解析十进制字符串（如 "41.667"、"0.15"）为分数。 */
function parseDecimal(text: string): { n: bigint; d: bigint } {
  const s = text.trim();
  if (!/^[+-]?\d*\.?\d+(e[+-]?\d+)?$/i.test(s)) {
    throw new Error(`无法转换为分数：${text}`);
  }
  const lower = s.toLowerCase();
  const expMatch = lower.match(/e([+-]?\d+)$/);
  const exp = expMatch ? Number(expMatch[1]) : 0;
  const mantissa = lower.replace(/e[+-]?\d+$/, "");
  const neg = mantissa.startsWith("-");
  const unsigned = mantissa.replace(/^[+-]/, "");
  const [intPart = "", fracPart = ""] = unsigned.split(".");
  const digits = (intPart + fracPart) || "0";
  let n = BigInt(digits);
  let d = 10n ** BigInt(fracPart.length);
  if (exp > 0) n *= 10n ** BigInt(exp);
  else if (exp < 0) d *= 10n ** BigInt(-exp);
  return { n: neg ? -n : n, d };
}

export class Frac {
  readonly n: bigint; // 分子（符号承载者）
  readonly d: bigint; // 分母，恒为正

  constructor(n: bigint | number | string, d: bigint | number = 1n) {
    let bn: bigint;
    let bd: bigint;
    if (typeof n === "bigint") {
      bn = n;
      bd = typeof d === "bigint" ? d : BigInt(d);
    } else if (typeof n === "string") {
      const parsed = parseDecimal(n);
      bn = parsed.n;
      bd = typeof d === "bigint" ? d : BigInt(d);
      // 字符串仅允许分子单独出现
      if (bd === 1n) bd = parsed.d;
      else if (parsed.d !== 1n) throw new Error(`不支持的分数字符串：${n}/${d}`);
    } else {
      bn = BigInt(n);
      bd = typeof d === "bigint" ? d : BigInt(d);
    }
    if (bd === 0n) throw new Error("分母不能为 0");
    if (bd < 0n) {
      bn = -bn;
      bd = -bd;
    }
    const g = gcd(bn, bd) || 1n;
    this.n = bn / g;
    this.d = bd / g;
  }

  static readonly ONE = new Frac(1n);
  static readonly ZERO = new Frac(0n);

  /** 从数值/十进制文本精确转换（对应 demo 的 exact()）。 */
  static from(value: Frac | number | string): Frac {
    if (value instanceof Frac) return value;
    if (typeof value === "number") return new Frac(String(value));
    return new Frac(value);
  }

  add(o: Frac): Frac {
    return new Frac(this.n * o.d + o.n * this.d, this.d * o.d);
  }
  sub(o: Frac): Frac {
    return new Frac(this.n * o.d - o.n * this.d, this.d * o.d);
  }
  mul(o: Frac): Frac {
    return new Frac(this.n * o.n, this.d * o.d);
  }
  div(o: Frac): Frac {
    if (o.n === 0n) throw new Error("除数为 0");
    return new Frac(this.n * o.d, this.d * o.n);
  }
  neg(): Frac {
    return new Frac(-this.n, this.d);
  }
  min(o: Frac): Frac {
    return this.cmp(o) <= 0 ? this : o;
  }
  cmp(o: Frac): number {
    const l = this.n * o.d;
    const r = o.n * this.d;
    return l < r ? -1 : l > r ? 1 : 0;
  }
  isZero(): boolean {
    return this.n === 0n;
  }
  isPositive(): boolean {
    return this.n > 0n;
  }

  toNumber(): number {
    return Number(this.n) / Number(this.d);
  }

  /** 向上取整（d 恒正）。 */
  ceil(): number {
    if (this.n >= 0n) {
      const q = this.n / this.d;
      const r = this.n % this.d;
      return Number(r === 0n ? q : q + 1n);
    }
    return Number(this.n / this.d); // 截断朝零即负数向上取整
  }

  /** 数值展示：整数去掉小数点，其余按 %g 风格（最多 6 位有效数字）。 */
  fmt(): string {
    const num = this.toNumber();
    if (Number.isInteger(num)) return String(num);
    return String(parseFloat(num.toPrecision(6)));
  }

  toString(): string {
    return this.d === 1n ? this.n.toString() : `${this.n}/${this.d}`;
  }
}

/** 便捷构造。 */
export function fr(value: Frac | number | string): Frac {
  return Frac.from(value);
}
