export const products = [
  { id: "ruby", codeStem: "900000001", name: "红宝石面霜", series: "红宝石", group: "面霜", volume: 1620, rsp: 329, std: 0.86, coupon: 0.035, gift: 0.026, cogs: 120, fee: 0.086, commission: 0.015 },
  { id: "double", codeStem: "900000002", name: "双抗精华", series: "双抗", group: "精华", volume: 2100, rsp: 299, std: 0.82, coupon: 0.032, gift: 0.024, cogs: 104, fee: 0.083, commission: 0.012 },
  { id: "sunscreen", codeStem: "900000003", name: "盾护防晒", series: "防晒", group: "防晒", volume: 1250, rsp: 189, std: 0.86, coupon: 0.025, gift: 0.019, cogs: 68, fee: 0.081, commission: 0.021 },
  { id: "source-serum", codeStem: "900000004", name: "源力精华", series: "源力", group: "精华", volume: 1060, rsp: 289, std: 0.84, coupon: 0.028, gift: 0.032, cogs: 111, fee: 0.083, commission: 0.016 },
  { id: "source-cream", codeStem: "900000005", name: "源力面霜", series: "源力", group: "面霜", volume: 820, rsp: 279, std: 0.85, coupon: 0.025, gift: 0.024, cogs: 96, fee: 0.081, commission: 0.014 },
  { id: "ruby-serum", codeStem: "900000006", name: "红宝石精华", series: "红宝石", group: "精华", volume: 1330, rsp: 359, std: 0.87, coupon: 0.031, gift: 0.025, cogs: 132, fee: 0.084, commission: 0.017 },
  { id: "ruby-lotion", codeStem: "900000007", name: "红宝石乳", series: "红宝石", group: "乳液", volume: 590, rsp: 239, std: 0.86, coupon: 0.029, gift: 0.021, cogs: 82, fee: 0.084, commission: 0.014 },
  { id: "ruby-toner", codeStem: "900000008", name: "红宝石水", series: "红宝石", group: "化妆水", volume: 660, rsp: 219, std: 0.84, coupon: 0.033, gift: 0.018, cogs: 69, fee: 0.084, commission: 0.014 },
  { id: "double-lotion", codeStem: "900000009", name: "双抗乳", series: "双抗", group: "乳液", volume: 750, rsp: 219, std: 0.84, coupon: 0.030, gift: 0.021, cogs: 78, fee: 0.082, commission: 0.014 },
  { id: "double-toner", codeStem: "900000010", name: "双抗水", series: "双抗", group: "化妆水", volume: 860, rsp: 199, std: 0.83, coupon: 0.032, gift: 0.020, cogs: 72, fee: 0.083, commission: 0.013 },
  { id: "double-mask", codeStem: "900000011", name: "双抗面膜", series: "双抗", group: "面膜", volume: 920, rsp: 159, std: 0.81, coupon: 0.041, gift: 0.014, cogs: 53, fee: 0.080, commission: 0.018 },
  { id: "energy-cream", codeStem: "900000012", name: "能量面霜", series: "能量", group: "面霜", volume: 520, rsp: 469, std: 0.89, coupon: 0.026, gift: 0.025, cogs: 179, fee: 0.087, commission: 0.014 },
] as const;

export const demoSkus = products.flatMap((product) => [
  { ...product, code: `${product.codeStem}1`, skuName: `${product.name} 标准装`, volume: product.volume * 0.65 },
  {
    ...product,
    code: `${product.codeStem}2`,
    skuName: `${product.name} 加量装`,
    volume: product.volume * 0.35,
    rsp: Math.round(product.rsp * 1.25),
    cogs: Math.round(product.cogs * 1.20),
  },
]);

export const scopeTokens = (scope: string) => [...new Set(scope.split(/[、,，/;；\s]+/).filter(Boolean))];
