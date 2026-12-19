// Measures the trade page under a busy open (10 Dec 2026: the live price lagged at the open). Drives a
// test copy on the simulated feed (see the README's test copy) in headless Chrome with the simulator's burst on
// (st.simBurst: n trades a chart every 50 ms), then reads frames a second, long tasks, the page's own stalls and, with
// PROFILE=1, where the CPU went by function (source maps read when the copy was built with NEXT_SOURCE_MAPS=1).
// Usage: BASE_URL=http://127.0.0.1:3031/ node scripts/live-burst.mjs [burst] [seconds]
import { chromium } from "playwright-core";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";

const burst = Number(process.argv[2] ?? 20);
const seconds = Number(process.argv[3] ?? 15);
const base = process.env.BASE_URL ?? "http://127.0.0.1:3031/";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1512, height: 900 }, deviceScaleFactor: 2 });
await page.addInitScript((n) => localStorage.setItem("st.simBurst", String(n)), burst);
await page.goto(base, { waitUntil: "load" });
await page.waitForTimeout(Number(process.env.SETTLE_MS ?? 8000));
// TF=1m: every chart onto that timeframe (the toolbar's button, once a chart for each, as charts may not be linked)
if (process.env.TF) {
  const charts = await page.locator("canvas").count();
  for (const [x, y] of [[300, 400], [1100, 250], [1100, 700]]) {
    await page.mouse.click(x, y);
    await page.getByRole("button", { name: process.env.TF, exact: true }).first().click().catch(() => {});
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(Number(process.env.SETTLE_MS ?? 8000));
  console.log("charts on", process.env.TF, await page.evaluate(() => [...document.body.innerText.matchAll(/(MNQ|MES|MYM|M2K|NQ|ES) · (\\w+)/g)].map((m) => m[0]).join(", ")));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
}
const client = await page.context().newCDPSession(page);
if (process.env.PROFILE) {
  await client.send("Profiler.enable");
  await client.send("Profiler.setSamplingInterval", { interval: 200 });
  await client.send("Profiler.start");
}
const result = await page.evaluate(async (ms) => {
  const long = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) long.push(e.duration); }).observe({ type: "longtask", buffered: false });
  let frames = 0, worst = 0, prev = performance.now(), over33 = 0;
  let stop = false;
  const frame = (t) => { frames++; const d = t - prev; prev = t; worst = Math.max(worst, d); if (d > 33) over33++; if (!stop) requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  let late = 0, last = performance.now(), stalls = 0;
  const timer = setInterval(() => { const now = performance.now(); const l = now - last - 100; last = now; if (l >= 150) { stalls++; late += l; } }, 100);
  const t0 = performance.now();
  await new Promise((r) => setTimeout(r, ms));
  stop = true; clearInterval(timer);
  const span = (performance.now() - t0) / 1000;
  const measures = performance.getEntriesByType("measure").filter((m) => m.name.startsWith("sinktrades ") && m.startTime >= t0);
  const kinds = {};
  for (const m of measures) { const k = m.name.split(" ")[1]; kinds[k] = Math.round((kinds[k] ?? 0) + m.duration); }
  return { fps: +(frames / span).toFixed(1), worstFrame: Math.round(worst), framesOver33: over33, longTasks: long.length, longMs: Math.round(long.reduce((s, x) => s + x, 0)), stalls, stallMs: Math.round(late), timed: kinds };
}, seconds * 1000);
console.log(`burst ${burst}:`, JSON.stringify(result));
if (process.env.PROFILE) {
  const { profile } = await client.send("Profiler.stop");
  const total = profile.endTime - profile.startTime;
  const dt = new Map();
  profile.samples.forEach((id, i) => dt.set(id, (dt.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
  const maps = new Map();
  const mapFor = async (url) => {
    if (!url.includes("/_next/")) return null;
    if (!maps.has(url)) maps.set(url, fetch(url).then((r) => r.text()).then((t) => { const m = /sourceMappingURL=(\S+)/.exec(t); return m ? fetch(new URL(m[1], url)) : null; }).then((r) => (r?.ok ? r.json() : null)).then((j) => (j ? new TraceMap(j) : null)).catch(() => null));
    return maps.get(url);
  };
  const self = new Map();
  for (const node of profile.nodes) {
    const t = dt.get(node.id) ?? 0;
    if (!t) continue;
    const f = node.callFrame;
    let name = `${f.functionName || "(anon)"} ${f.url.split("/").pop()}:${f.lineNumber}`;
    const map = await mapFor(f.url);
    if (map) {
      const o = originalPositionFor(map, { line: f.lineNumber + 1, column: f.columnNumber });
      if (o.source) name = `${o.name ?? f.functionName ?? "(anon)"} ${o.source.replace(/^.*?(src\/|node_modules\/)/, "$1")}:${o.line}`;
    }
    self.set(name, (self.get(name) ?? 0) + t);
  }
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.TOP ?? 30));
  console.log(`profile ${Math.round(total / 1000)} ms`);
  for (const [n, t] of top) console.log(`${(t / 1000).toFixed(0).padStart(6)} ms ${((100 * t) / total).toFixed(1).padStart(5)}%  ${n}`);
}
await browser.close();
