export const integer = (value: number) => new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 }).format(value);
export const percent = (value: number, digits = 1) => `${(value * 100).toFixed(digits)}%`;
export const tenThousands = (value: number, digits = 1) => (value / 10_000).toFixed(digits);
export const signed = (value: number) => value > 0 ? "+" : value < 0 ? "−" : "";
export const money = (value: number, digits = 1) => `${signed(value)}${tenThousands(Math.abs(value), digits)} 万元`;
export const shortDate = (value: string) => value.slice(5).replace("-", ".");
