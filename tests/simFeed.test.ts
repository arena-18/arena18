import { describe, expect, it } from "vitest";
import { SimulatedFeed } from "@/lib/market/simFeed";
import type { Bar } from "@/lib/market/types";

// 15 Dec 2026: simulated markets of one family move together, as the real ones do. Generated on their own they parted
// on every candle, and everything that compares markets (SMT lines above all) marked nearly all of them.
describe("simulated markets of one family", () => {
  const moves = (bars: Bar[]) => bars.slice(-600).map((b) => (b.close - b.open) / b.open);
  const correlation = (a: number[], b: number[]) => {
    const n = Math.min(a.length, b.length);
    const mean = (v: number[]) => v.slice(0, n).reduce((s, x) => s + x, 0) / n;
    const [ma, mb] = [mean(a), mean(b)];
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let i = 0; i < n; i++) {
      ab += (a[i] - ma) * (b[i] - mb);
      aa += (a[i] - ma) ** 2;
      bb += (b[i] - mb) ** 2;
    }
    return ab / Math.sqrt(aa * bb);
  };

  // Five markets of generated history: seconds on a slow machine, so it gets more than the usual 5 s
  it("move together within a family, and on their own across families", { timeout: 30_000 }, async () => {
    const feed = new SimulatedFeed();
    const [nq, es, ym, cl, gc] = await Promise.all(["NQ", "ES", "YM", "CL", "GC"].map((s) => feed.getBars(s, "15m")));
    expect(correlation(moves(nq), moves(es))).toBeGreaterThan(0.7);
    expect(correlation(moves(nq), moves(ym))).toBeGreaterThan(0.7);
    expect(Math.abs(correlation(moves(nq), moves(cl)))).toBeLessThan(0.3);
    expect(Math.abs(correlation(moves(nq), moves(gc)))).toBeLessThan(0.3);
  });

  it("keeps a micro on its mini's path", async () => {
    const feed = new SimulatedFeed();
    const [nq, mnq] = await Promise.all([feed.getBars("NQ", "15m"), feed.getBars("MNQ", "15m")]);
    expect(mnq.at(-10)?.close).toBe(nq.at(-10)?.close);
  });
});
