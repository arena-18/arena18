import { getSymbol, roundToTick, type SymbolInfo } from "./symbols";
import { bucketStart, barOpenUtc, etMinuteOfDay } from "./time";
import type { Bar, BarsOptions, MarketDataFeed, Print, Quote, Timeframe, Unsubscribe } from "./types";

// A deterministic price simulator. Every price is a pure function of the
// clock, so reloading the page (or opening it on another device) shows the
// same history, and paper fills always sit on the candles that produced them.

const SUBSTEPS = 120; // price changes twice a second
const SUBSTEP_SECONDS = 60 / SUBSTEPS;
const HISTORY_DAYS = 70;
const TICK_INTERVAL_MS = 250;
// Fixed origin of the random walk. Moving it changes every simulated price.
const ANCHOR_MINUTE = Date.UTC(2026, 0, 4, 23) / 60000;
const MEAN_REVERSION = 3.5e-5;
// Markets of one family (the indexes, energy, metals) share most of each minute's move, as the real ones do: generated
// on their own (until 15 Dec 2026) they parted ways on every candle, so anything comparing markets, the SMT lines on
// the higher-timeframe candles above all, marked nearly every candle. The share of a minute's move that is the
// family's; the rest is the market's own. Changing it changes every simulated price.
const FAMILY_SHARE = 0.97;
const OWN_SHARE = Math.sqrt(1 - FAMILY_SHARE * FAMILY_SHARE);

function hash32(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 15;
  h = Math.imul(h ^ b, 0xc2b2ae35);
  h ^= h >>> 13;
  h = Math.imul(h ^ c, 0x27d4eb2f);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Roughly standard-normal value from one hash (sum of three 10-bit uniforms). */
function gauss(a: number, b: number, c: number): number {
  const h = hash32(a, b, c);
  const sum = (h & 1023) + ((h >>> 10) & 1023) + ((h >>> 20) & 1023);
  return (sum - 1534.5) / 511.6;
}

function uniform(a: number, b: number, c: number): number {
  return (hash32(a, b, c) + 0.5) / 4294967296;
}

function seedFor(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Activity by New York time of day: quiet overnight, busiest at the cash open. */
function activity(minuteOfDay: number): number {
  if (minuteOfDay >= 18 * 60 || minuteOfDay < 2 * 60) return 0.45;
  if (minuteOfDay < 8 * 60) return 0.6;
  if (minuteOfDay < 9 * 60 + 30) return 0.9;
  if (minuteOfDay < 11 * 60 + 30) return 1.8;
  if (minuteOfDay < 14 * 60) return 1.0;
  if (minuteOfDay < 16 * 60) return 1.4;
  return 0.5;
}

interface MinutePath {
  minute: number;
  prices: Float64Array;
  volume: number;
}

class SimPath {
  private readonly seed: number;
  /** The family's seed, or null for a market on its own */
  private readonly family: number | null;
  private firstMinute = 0;
  /** Deviation from base price (as a fraction) at the close of each stored minute */
  private deviation = 0;
  private nextMinute = 0;
  private open: number[] = [];
  private high: number[] = [];
  private low: number[] = [];
  private close: number[] = [];
  private volume: number[] = [];
  private forming: MinutePath | null = null;
  private formingOpenDeviation = 0;

  constructor(
    private readonly info: SymbolInfo,
    nowMinute: number,
  ) {
    this.seed = seedFor(info.sim.key);
    this.family = info.sim.family ? seedFor(`family:${info.sim.family}`) : null;
    const start = Math.max(ANCHOR_MINUTE, nowMinute - HISTORY_DAYS * 1440);
    for (let m = ANCHOR_MINUTE; m < start; m++) this.deviation = this.step(m, this.deviation);
    this.firstMinute = start;
    this.nextMinute = start;
    this.extendTo(nowMinute);
  }

  private step(minute: number, deviation: number): number {
    const act = activity(etMinuteOfDay(minute * 60));
    // Half-hour blocks lean one way so the tape trends instead of pure noise
    const block = Math.floor(minute / 30);
    const mixed = (salt: number, at: number) =>
      this.family === null ? gauss(this.seed, at, salt) : FAMILY_SHARE * gauss(this.family, at, salt) + OWN_SHARE * gauss(this.seed, at, salt);
    const lean = mixed(7, block) * 0.12;
    const shock = mixed(1, minute) + lean;
    return deviation + this.info.sim.volatility * act * shock - MEAN_REVERSION * deviation;
  }

  private priceOf(deviation: number): number {
    return roundToTick(this.info.sim.basePrice * (1 + deviation), this.info.tickSize);
  }

  private buildPath(minute: number, openDeviation: number): MinutePath {
    const closeDeviation = this.step(minute, openDeviation);
    const open = this.info.sim.basePrice * (1 + openDeviation);
    const close = this.info.sim.basePrice * (1 + closeDeviation);
    const act = activity(etMinuteOfDay(minute * 60));
    const sigma =
      (this.info.sim.basePrice * this.info.sim.volatility * act) / Math.sqrt(SUBSTEPS);

    // Brownian bridge from the minute's open to its close
    const walk = new Float64Array(SUBSTEPS + 1);
    for (let k = 1; k <= SUBSTEPS; k++) {
      walk[k] = walk[k - 1] + gauss(this.seed ^ 0x5bd1e995, minute, k);
    }
    const prices = new Float64Array(SUBSTEPS + 1);
    const end = walk[SUBSTEPS];
    for (let k = 0; k <= SUBSTEPS; k++) {
      const f = k / SUBSTEPS;
      const raw = open + (close - open) * f + sigma * (walk[k] - f * end);
      prices[k] = roundToTick(raw, this.info.tickSize);
    }
    const volume = Math.max(
      1,
      Math.round(this.info.sim.baseVolume * act * act * (0.4 + 1.2 * uniform(this.seed, minute, 3))),
    );
    return { minute, prices, volume };
  }

  /** Completes every minute before `nowMinute` and prepares the forming one. */
  extendTo(nowMinute: number): void {
    while (this.nextMinute < nowMinute) {
      const path =
        this.forming && this.forming.minute === this.nextMinute
          ? this.forming
          : this.buildPath(this.nextMinute, this.deviation);
      let high = -Infinity;
      let low = Infinity;
      for (let k = 0; k <= SUBSTEPS; k++) {
        const p = path.prices[k];
        if (p > high) high = p;
        if (p < low) low = p;
      }
      this.open.push(path.prices[0]);
      this.high.push(high);
      this.low.push(low);
      this.close.push(path.prices[SUBSTEPS]);
      this.volume.push(path.volume);
      this.deviation = this.step(this.nextMinute, this.deviation);
      this.nextMinute++;
    }
    if (!this.forming || this.forming.minute !== nowMinute) {
      this.formingOpenDeviation = this.deviation;
      this.forming = this.buildPath(nowMinute, this.formingOpenDeviation);
    }
  }

  private formingBar(nowSeconds: number): Bar {
    const path = this.forming!;
    const elapsed = nowSeconds - path.minute * 60;
    const k = Math.min(SUBSTEPS - 1, Math.max(0, Math.floor(elapsed / SUBSTEP_SECONDS)));
    let high = -Infinity;
    let low = Infinity;
    for (let i = 0; i <= k; i++) {
      const p = path.prices[i];
      if (p > high) high = p;
      if (p < low) low = p;
    }
    return {
      time: path.minute * 60,
      open: path.prices[0],
      high,
      low,
      close: path.prices[k],
      volume: Math.max(1, Math.round((path.volume * (k + 1)) / SUBSTEPS)),
    };
  }

  lastPrice(nowSeconds: number): number {
    this.extendTo(Math.floor(nowSeconds / 60));
    return this.formingBar(nowSeconds).close;
  }

  /** The minute forming now, as far as it has gone */
  formingMinute(nowSeconds: number): Bar {
    this.extendTo(Math.floor(nowSeconds / 60));
    return this.formingBar(nowSeconds);
  }

  /** Bars of `timeframe` from the bar labelled `fromBarTime` (or all history) up to now. */
  bars(timeframe: Timeframe, nowSeconds: number, fromBarTime?: number): Bar[] {
    const nowMinute = Math.floor(nowSeconds / 60);
    this.extendTo(nowMinute);
    const fromMinute =
      fromBarTime === undefined
        ? this.firstMinute
        : Math.max(this.firstMinute, Math.floor(barOpenUtc(fromBarTime, timeframe) / 60));

    const out: Bar[] = [];
    let current: Bar | null = null;
    const add = (time: number, o: number, h: number, l: number, c: number, v: number) => {
      const bucket = timeframe === "1m" ? time : bucketStart(time, timeframe);
      if (!current || current.time !== bucket) {
        current = { time: bucket, open: o, high: h, low: l, close: c, volume: v };
        out.push(current);
        return;
      }
      if (h > current.high) current.high = h;
      if (l < current.low) current.low = l;
      current.close = c;
      current.volume += v;
    };

    for (let m = fromMinute; m < nowMinute; m++) {
      const i = m - this.firstMinute;
      add(m * 60, this.open[i], this.high[i], this.low[i], this.close[i], this.volume[i]);
    }
    const forming = this.formingBar(nowSeconds);
    add(forming.time, forming.open, forming.high, forming.low, forming.close, forming.volume);

    // History starts mid-bucket for higher timeframes; drop that partial first bar
    if (fromBarTime === undefined && timeframe !== "1m" && out.length > 1) out.shift();
    return out;
  }
}

interface BarSubscription {
  symbol: string;
  timeframe: Timeframe;
  lastBarTime: number | undefined;
  onBar: (bar: Bar) => void;
}

interface QuoteSubscription {
  symbol: string;
  lastPrice: number | undefined;
  onQuote: (quote: Quote) => void;
}

interface PrintSubscription {
  symbol: string;
  /** The minute and its volume at the last tick, so each tick prints only what traded since */
  minute: number;
  volume: number;
  lastPrice: number | undefined;
  onPrint: (print: Print) => void;
}

const BURST_MS = 50;

function readBurst(): number {
  try {
    const n = Number(globalThis.localStorage?.getItem("st.simBurst"));
    return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 500) : 0;
  } catch {
    return 0;
  }
}

export class SimulatedFeed implements MarketDataFeed {
  readonly id = "sim";
  readonly label = "Simulated feed";
  readonly kind = "simulated" as const;

  private paths = new Map<string, SimPath>();
  private barSubs = new Set<BarSubscription>();
  private quoteSubs = new Set<QuoteSubscription>();
  private printSubs = new Set<PrintSubscription>();
  private timer: ReturnType<typeof setInterval> | null = null;

  private path(symbol: string): SimPath {
    const info = getSymbol(symbol);
    // Micro and mini contracts share tick size, so one path serves both
    const cacheKey = `${info.sim.key}:${info.tickSize}`;
    let path = this.paths.get(cacheKey);
    if (!path) {
      path = new SimPath(info, Math.floor(Date.now() / 60000));
      this.paths.set(cacheKey, path);
    }
    return path;
  }

  async getBars(symbol: string, timeframe: Timeframe, options?: BarsOptions): Promise<Bar[]> {
    const bars = this.path(symbol).bars(timeframe, Date.now() / 1000);
    return options?.recent ? bars.slice(-options.recent) : bars;
  }

  /** Latest price without subscribing. Simulator only: real feeds are push-based. */
  peek(symbol: string): number {
    return this.path(symbol).lastPrice(Date.now() / 1000);
  }

  subscribeBars(symbol: string, timeframe: Timeframe, onBar: (bar: Bar) => void): Unsubscribe {
    const sub: BarSubscription = { symbol, timeframe, lastBarTime: undefined, onBar };
    this.barSubs.add(sub);
    this.start();
    return () => {
      this.barSubs.delete(sub);
      this.stopIfIdle();
    };
  }

  subscribeQuote(symbol: string, onQuote: (quote: Quote) => void): Unsubscribe {
    const sub: QuoteSubscription = { symbol, lastPrice: undefined, onQuote };
    this.quoteSubs.add(sub);
    this.start();
    return () => {
      this.quoteSubs.delete(sub);
      this.stopIfIdle();
    };
  }

  /**
   * Simulated order flow (26 Oct 2026, for the chart's bubbles and delta candles in the test copy): what traded since the
   * last tick as one print at the price, marked Buy on an uptick, Sell on a downtick and either at random between
   */
  subscribePrints(symbol: string, onPrint: (print: Print) => void): Unsubscribe {
    const sub: PrintSubscription = { symbol, minute: 0, volume: 0, lastPrice: undefined, onPrint };
    this.printSubs.add(sub);
    this.start();
    return () => {
      this.printSubs.delete(sub);
      this.stopIfIdle();
    };
  }

  /**
   * A busy open on demand (10 Dec 2026, for measuring the page under the 09:30 burst in the test copy): with
   * `st.simBurst` set to n in the browser's storage, a tick every BURST_MS sends each chart n trades a tick, the forming
   * candle's close stepping within its range, as a real feed sends one update a trade
   */
  private burst = readBurst();

  private start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.burst ? BURST_MS : TICK_INTERVAL_MS);
  }

  private stopIfIdle(): void {
    if (this.timer && this.barSubs.size === 0 && this.quoteSubs.size === 0 && this.printSubs.size === 0) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    const nowMs = Date.now();
    const nowSeconds = nowMs / 1000;
    for (const sub of [...this.barSubs]) {
      // Re-sending from the last delivered bar also finalises any bars that
      // closed while the tab was asleep.
      const bars = this.path(sub.symbol).bars(sub.timeframe, nowSeconds, sub.lastBarTime);
      for (const bar of bars) {
        if (sub.lastBarTime !== undefined && bar.time < sub.lastBarTime) continue;
        sub.lastBarTime = bar.time;
        sub.onBar(bar);
      }
      const last = bars[bars.length - 1];
      if (this.burst && last) for (let i = 0; i < this.burst; i++) sub.onBar({ ...last, close: last.low + (last.high - last.low) * uniform(seedFor(sub.symbol), nowMs, i) });
    }
    for (const sub of [...this.quoteSubs]) {
      const price = this.path(sub.symbol).lastPrice(nowSeconds);
      if (this.burst) for (let i = 0; i < this.burst; i++) sub.onQuote({ symbol: sub.symbol, price, time: nowMs });
      if (price === sub.lastPrice) continue;
      sub.lastPrice = price;
      sub.onQuote({ symbol: sub.symbol, price, time: nowMs });
    }
    for (const sub of [...this.printSubs]) {
      const minute = this.path(sub.symbol).formingMinute(nowSeconds);
      const size = minute.time === sub.minute ? minute.volume - sub.volume : minute.volume;
      const was = sub.lastPrice;
      [sub.minute, sub.volume, sub.lastPrice] = [minute.time, minute.volume, minute.close];
      if (size <= 0 || was === undefined) continue;
      const side = minute.close > was ? 1 : minute.close < was ? -1 : uniform(seedFor(sub.symbol), Math.floor(nowMs), 7) < 0.5 ? 1 : -1;
      sub.onPrint({ symbol: sub.symbol, price: minute.close, size, time: nowSeconds, side });
    }
  }
}
