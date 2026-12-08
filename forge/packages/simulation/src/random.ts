/** Small seeded PRNG (mulberry32) so every simulation run can be reproduced from its seed. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normal(rng: () => number): number {
  let u = 0;
  while (u === 0) u = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** Lognormal sample parameterised by its median and 90th percentile, the way people estimate. */
export function lognormalFromP50P90(rng: () => number, p50: number, p90: number): number {
  if (p50 <= 0) return 0;
  const sigma = Math.max(0, Math.log(Math.max(p90, p50)) - Math.log(p50)) / 1.2816;
  return Math.exp(Math.log(p50) + sigma * normal(rng));
}

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function summarise(values: number[]): {
  mean: number;
  p50: number;
  p90: number;
  p99: number;
  min: number;
  max: number;
} {
  const s = [...values].sort((a, b) => a - b);
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return {
    mean: round(s.reduce((a, b) => a + b, 0) / Math.max(1, s.length)),
    p50: round(quantile(s, 0.5)),
    p90: round(quantile(s, 0.9)),
    p99: round(quantile(s, 0.99)),
    min: round(s[0] ?? 0),
    max: round(s[s.length - 1] ?? 0),
  };
}
