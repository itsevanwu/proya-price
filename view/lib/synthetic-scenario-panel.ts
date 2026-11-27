import { planHistory, type Depth } from "./plan";

const daysInMs = 86_400_000;
const start = Date.parse(planHistory.start);
export const dates = Array.from({ length: (Date.parse(planHistory.end) - start) / daysInMs + 1 }, (_, day) =>
  new Date(start + day * daysInMs).toISOString().slice(0, 10),
);

export const profiles = [
  { unit: "双抗精华", series: "双抗", group: "精华", volume: 2_100, rsp: 299, paid: 0.83, std: 0.82, coupon: 0.032, gift: 0.024, cogs: 104, fee: 0.083, commission: 0.012 },
  { unit: "源力精华", series: "源力", group: "精华", volume: 1_060, rsp: 289, paid: 0.85, std: 0.84, coupon: 0.028, gift: 0.032, cogs: 111, fee: 0.083, commission: 0.016 },
  { unit: "红宝石面霜", series: "赋能鲜颜（红宝石）", group: "面霜", volume: 1_620, rsp: 329, paid: 0.86, std: 0.86, coupon: 0.035, gift: 0.026, cogs: 120, fee: 0.086, commission: 0.015 },
  { unit: "盾护防晒", series: "防晒", group: "防晒", volume: 1_250, rsp: 189, paid: 0.87, std: 0.86, coupon: 0.025, gift: 0.019, cogs: 68, fee: 0.081, commission: 0.021 },
];

const promoCenters = [[3, 8], [5, 20], [6, 16], [8, 18], [9, 9], [11, 6], [12, 12]];
const promo = dates.map((date) => {
  const now = Date.parse(date);
  const year = Number(date.slice(0, 4));
  return Math.max(...promoCenters.map(([month, day]) => {
    const distance = Math.abs(now - Date.UTC(year, month - 1, day)) / daysInMs;
    return Math.max(0, 1 - distance / 6);
  }));
});

export const zeroDepth: Depth = { x_price: 0, x_order: 0, x_gift: 0 };
export const passThrough = 0.70;
export const lagDays = 7;
const lagWeight = Array.from({ length: lagDays }, (_, index) => 0.7 ** index);
const weightSum = lagWeight.reduce((sum, weight) => sum + weight, 0);

export const panel = profiles.map((profile, unit) => dates.map((_, day) => {
  const wave = Math.sin(day / 25 + unit);
  const node = promo[day];
  const up = Math.sin(day * 1.52 + unit) * 0.010;
  return {
    std: profile.std + 0.009 * wave,
    coupon: profile.coupon + 0.003 * wave,
    giftRatio: profile.gift + 0.004 * wave,
    baselinePaid: profile.rsp * (profile.paid + 0.009 * wave),
    baselineGift: profile.rsp * (profile.gift + 0.004 * wave),
    originalDepth: { x_price: 0.113 * node + up, x_order: 0.096 * node + up / 2, x_gift: 0.044 * node - up / 3 },
    originalDemand: profile.volume * (1 + 0.12 * Math.sin(day * 2 * Math.PI / 7) + 0.17 * wave + 0.55 * node),
  };
}));

type Features = [number, number, number, number, number, number, number];
export type Coefficients = Features;

export function makeFeatures(path: Depth[][], from: number, to: number): Features[][] {
  const visibleDepth = path.map((row) => row.map((point) => Math.max(0, point.x_price + point.x_order)));
  return path.map((row, unit) => {
    const peers = profiles.map((profile, index) => ({ ...profile, index }))
      .filter((profile) => profile.index !== unit && profile.group === profiles[unit].group);
    const weight = peers.reduce((sum, peer) => sum + peer.volume, 0);
    const result: Features[] = [];
    for (let day = from; day <= to; day += 1) {
      const point = row[day];
      let pre = 0;
      let post = 0;
      for (let distance = 1; distance <= lagDays; distance += 1) {
        const w = lagWeight[distance - 1] / weightSum;
        pre += w * (visibleDepth[unit][day + distance] ?? 0);
        post += w * (visibleDepth[unit][day - distance] ?? 0);
      }
      const cross = weight > 0 ? peers.reduce((sum, peer) => sum + peer.volume * visibleDepth[peer.index][day], 0) / weight : 0;
      result.push([point.x_price, point.x_order, point.x_gift, pre, post, Math.max(0, point.x_price) ** 2, cross]);
    }
    return result;
  });
}

export function logEffect(features: Features, coeff: Coefficients): number {
  return features[0] * coeff[0] + features[1] * coeff[1] + features[2] * coeff[2] + features[3] * coeff[3]
    + features[4] * coeff[4] + features[5] * coeff[5] + features[6] * coeff[6];
}

const central: Coefficients = [3.9, 1.50, 0.32, -0.35, -0.30, 0.95, -0.50];
export const demoDraws = Array.from({ length: 81 }, (_, index): Coefficients => [
  central[0] + 0.52 * Math.sin(index * 2.1),
  central[1] + 0.36 * Math.cos(index * 1.6),
  central[2] + 0.24 * Math.sin(index * 1.2),
  central[3] + 0.14 * Math.cos(index * 1.72),
  central[4] + 0.14 * Math.sin(index * 2.6),
  central[5] + 0.20 * Math.sin(index * 1.35),
  central[6] + 0.22 * Math.cos(index * 2.7),
]);

export const historicalPath = panel.map((row) => row.map((point) => point.originalDepth));
export const historicalFeatures = makeFeatures(historicalPath, 0, dates.length - 1);
export const observedUnits = panel.map((row, unit) => row.map((point, day) =>
  Math.round(point.originalDemand * Math.exp(logEffect(historicalFeatures[unit][day], central))),
));
