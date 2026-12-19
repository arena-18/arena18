// This file is a port of a Pine Script® indicator subject to the terms of the Mozilla Public License 2.0 at
// https://mozilla.org/MPL/2.0/
// © arleay (PSwingPlus, "PattySwingPlus", free at stopgettingscammed.vercel.app/indicators/patty-swing-plus)

import { formatPrice, type SymbolInfo } from "../market/symbols";
import { bucketStart, etCalendarDay, etMinuteOfDay, parseClock } from "../market/time";
import { timeframeSeconds, type Bar, type Timeframe } from "../market/types";
import { clock, isForming } from "./ifvg";
import { atr } from "./ta";
import { recentStart, shiftDrawings } from "./recent";
import { AUTO_COLOR, resolveColor, withAlpha, type Drawing, type IndicatorDefinition, type InputSpec, type LabelDrawing, type Params, type TableOutput } from "./types";

// PSwingPlus (3 Nov 2026, from its page and source): one New York open setup. The 09:00-09:30 premarket
// high and low; from the 09:30 open a key level tapped (an unfilled 5m, 15m, 1H or 4H gap traded into and held, or a
// 5m or 1H three-bar swing traded through), then a chart-timeframe gap made at the extreme of the opening move, then a
// closed bar back through its far edge: PB+ or PB−, inside the entry window (to 09:50). The stop a tick buffer past the
// opening move's extreme, the target the nearest key level at least 1R away (else 1R), the stop to entry at a level
// between, out at 11:00. Ported rule for rule from the Pine, with these differences, all this app's:
//   - the higher timeframes' candles are built from the chart's bars, or from 1m bars on a chart that does not divide
//     5m (2m, 3m), where TradingView reads its own; the HTF candles' highs and lows are the same, the EMA and ATR warm up
//     on the bars loaded rather than the whole history;
//   - it runs on the newest bars only (`recentStart`, about 11 days of 1m), as the IFVG does, as TradingView's runs on
//     the bars it has loaded;
//   - the lines are the chart's text colour by default, where the Pine draws black;
//   - no alerts, and the setup panel's "Credit" row is kept as the author wrote it.
// The trader's charts start at 1m, so its 15-second charts are not here.

export const PATTY_ID = "patty-swing";

const HTF: Timeframe[] = ["5m", "15m", "1h", "4h"];
const TF_NAME = ["5m", "15m", "1H", "4H"];
const CAPG = 10;
const CAPL = 5;
const CAPA = 8;

interface Gap {
  tf: number;
  bull: boolean;
  top: number;
  bot: number;
  /** Bar index of its first candle on the chart */
  t0: number;
  dead: boolean;
  keyed: boolean;
  used: boolean;
}

interface Lvl {
  tf: number;
  isHigh: boolean;
  px: number;
  t0: number;
}

interface Key {
  /** 0 long, 1 short */
  dir: number;
  name: string;
  px: number;
  t: number;
  gap: Gap | null;
}

interface Arm {
  dir: number;
  top: number;
  bot: number;
  t0: number;
  used: boolean;
}

interface Pend {
  dir: number;
  gTop: number;
  gBot: number;
  gT0: number;
  invClose: number;
  body: number;
  rng: number;
  wait: number;
  fresh: boolean;
  keyTxt: string;
}

export interface PattyDay {
  day: number;
  /** 09:30 and the window's end that calendar day (unix seconds) */
  openT: number;
  winEndT: number;
  pmT0: number | null;
  pmHi: number | null;
  pmLo: number | null;
  openPx: number | null;
  /** The bars that first traded past the premarket high and low after the open */
  swHi: number | null;
  swLo: number | null;
  rHi: number | null;
  rHiIdx: number;
  rLo: number | null;
  rLoIdx: number;
  /** The high before the low (and the low before the high), where the leg into each extreme started */
  hiBL: number;
  hiBLIdx: number;
  cumAtLow: number;
  loBH: number;
  loBHIdx: number;
  cumAtHigh: number;
  cum: number;
  trades: number;
}

/** 0 open, 1 stop at entry, 2 target, 3 stopped at entry, 4 stopped, 5 time exit */
export type TradeState = 0 | 1 | 2 | 3 | 4 | 5;

export interface PattyTrade {
  dir: 1 | -1;
  entry: number;
  sl: number;
  tp: number;
  tpName: string;
  beTrig: number | null;
  beName: string;
  risk: number;
  t0: number;
  holdAt: number;
  state: TradeState;
  /** The bar it ended on */
  exitBar: number | null;
  rExit: number | null;
  contracts: number;
  keyTxt: string;
  gTop: number;
  gBot: number;
  gT0: number;
  /** The opening leg: from where it started to its extreme */
  legFrom: { x: number; y: number };
  legTo: { x: number; y: number };
}

interface Candle {
  time: number;
  high: number;
  low: number;
  close: number;
}

/** The Pine's inputs, read once */
interface Rules {
  filt: boolean;
  pm: { from: number; to: number } | null;
  win: { from: number; to: number } | null;
  gapOn: boolean[];
  swingOn: boolean[];
  gapMin: number;
  legGap: boolean;
  extra: number;
  maxDay: number;
  maxOpen: number;
  fBias: boolean;
  biasLen: number;
  fPm: boolean;
  pmMax: number;
  fSweep: boolean;
  fDisp: boolean;
  disp: number;
  bodyPct: number;
  fLeg: boolean;
  eff: number;
  stopBuf: number;
  maxSl: number;
  tpLevel: boolean;
  minR: number;
  fixedR: number;
  be: boolean;
  minBeR: number;
  riskUsd: number;
  hold: number;
  tradesShown: number;
  days: number;
  delStopped: boolean;
}

const num = (v: unknown, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const span = (a: unknown, b: unknown) => {
  const from = parseClock(String(a ?? ""));
  const to = parseClock(String(b ?? ""));
  return from !== null && to !== null && to > from ? { from, to } : null;
};

function rulesOf(params: Params): Rules {
  return {
    filt: params.preset === "filtered",
    pm: span(params.pmStart, params.pmEnd),
    win: span(params.winStart, params.winEnd),
    gapOn: [params.g5 !== false, params.g15 !== false, params.g60 !== false, params.g240 !== false],
    swingOn: [params.s5 !== false, false, params.s60 !== false, false],
    gapMin: Math.max(0, num(params.gapMin, 0)),
    legGap: params.legGap !== false,
    extra: Math.max(0, Math.min(2, Math.round(num(params.extra, 0)))),
    maxDay: Math.max(0, Math.round(num(params.maxDay, 2))),
    maxOpen: Math.max(1, Math.round(num(params.maxOpen, 1))),
    fBias: params.fBias !== false,
    biasLen: Math.max(5, Math.round(num(params.biasLen, 50))),
    fPm: params.fPm !== false,
    pmMax: num(params.pmMax, 2.5),
    fSweep: params.fSweep !== false,
    fDisp: params.fDisp !== false,
    disp: num(params.disp, 1),
    bodyPct: num(params.bodyPct, 50),
    fLeg: params.fLeg !== false,
    eff: num(params.eff, 0.35),
    stopBuf: Math.max(0, num(params.stopBuf, 2)),
    maxSl: Math.max(0, num(params.maxSl, 0)),
    tpLevel: params.tpMode !== "fixed",
    minR: num(params.minR, 1),
    fixedR: num(params.fixedR, 1),
    be: params.be !== false,
    minBeR: num(params.minBeR, 0.25),
    riskUsd: num(params.riskUsd, 300),
    hold: Math.max(10, Math.min(16, Math.round(num(params.hold, 11)))),
    tradesShown: Math.max(1, Math.round(num(params.tradesShown, 10))),
    days: Math.max(1, Math.round(num(params.days, 3))),
    delStopped: params.delStopped !== false,
  };
}

/** One higher timeframe's candles built from finer bars, handed over once closed by the chart's bar */
class HtfFeed {
  readonly closed: Candle[] = [];
  private cur: Candle | null = null;
  private k = 0;
  private readonly sec: number;
  constructor(
    private readonly tf: Timeframe,
    private readonly source: readonly Bar[],
  ) {
    this.sec = timeframeSeconds(tf);
  }
  /** Candles that ended by the chart bar opening at `time` (as Pine's request.security with [1] and lookahead) */
  advance(time: number): Candle[] {
    const upTo = bucketStart(time, this.tf);
    const out: Candle[] = [];
    while (this.k < this.source.length && this.source[this.k].time < upTo) {
      const b = this.source[this.k++];
      const t = bucketStart(b.time, this.tf);
      if (this.cur && this.cur.time !== t) {
        out.push(this.cur);
        this.cur = null;
      }
      if (!this.cur) this.cur = { time: t, high: b.high, low: b.low, close: b.close };
      else {
        if (b.high > this.cur.high) this.cur.high = b.high;
        if (b.low < this.cur.low) this.cur.low = b.low;
        this.cur.close = b.close;
      }
    }
    // The candle being built has ended once the chart's bar is past it
    if (this.cur && this.cur.time + this.sec <= upTo) {
      out.push(this.cur);
      this.cur = null;
    }
    for (const c of out) this.closed.push(c);
    if (this.closed.length > 8) this.closed.splice(0, this.closed.length - 8);
    return out;
  }
}

export interface PattyState {
  /** The bars it ran on, the last of them processed (a forming bar is left out, as the Pine's run on closed bars) */
  processed: number;
  day: PattyDay;
  days: PattyDay[];
  gaps: Gap[];
  lvls: Lvl[];
  keys: Key[];
  arms: Arm[];
  trades: PattyTrade[];
  /** Every trade taken, the deleted ones too, for tests and the record */
  taken: PattyTrade[];
  wins: number;
  losses: number;
  bes: number;
  rSum: number;
  blocked: number;
  blockedTxt: string;
  bias: 1 | -1;
  atr15: number | null;
}

const newDay = (day: number, openT: number, winEndT: number): PattyDay => ({
  day,
  openT,
  winEndT,
  pmT0: null,
  pmHi: null,
  pmLo: null,
  openPx: null,
  swHi: null,
  swLo: null,
  rHi: null,
  rHiIdx: -1,
  rLo: null,
  rLoIdx: -1,
  hiBL: NaN,
  hiBLIdx: -1,
  cumAtLow: 0,
  loBH: NaN,
  loBHIdx: -1,
  cumAtHigh: 0,
  cum: 0,
  trades: 0,
});

/** The bars the HTF candles are built from: 1m bars where the chart's do not divide 5m, else the chart's */
function sourceFor(bars: readonly Bar[], chart: Timeframe, lower?: { timeframe: Timeframe; bars: readonly Bar[] }): readonly Bar[] {
  if (300 % timeframeSeconds(chart) === 0 || !lower?.bars.length) return bars;
  const from = (bars[0]?.time ?? 0) - 3 * 4 * 3600;
  let lo = 0;
  let hi = lower.bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lower.bars[mid].time < from) lo = mid + 1;
    else hi = mid;
  }
  return lower.bars.slice(lo);
}

/** Runs the Pine's bar loop over `bars` (closed ones; the last is left out while `forming`) */
export function pattyRun(
  bars: readonly Bar[],
  chart: Timeframe,
  symbol: SymbolInfo,
  params: Params,
  forming = false,
  lower?: { timeframe: Timeframe; bars: readonly Bar[] },
): PattyState {
  const R = rulesOf(params);
  const tick = symbol.tickSize;
  const pointValue = symbol.tickValue / symbol.tickSize;
  const source = sourceFor(bars, chart, lower);
  const feeds = HTF.map((tf) => new HtfFeed(tf, source));
  const atrV = atr(bars as Bar[], 14);

  // The 1H EMA (Pine's ta.ema, seeded with the first `len` closes' mean) and the 15m ATR (ta.atr, an RMA of true range)
  let emaN = 0;
  let emaSum = 0;
  let ema: number | null = null;
  let lastH1Close: number | null = null;
  let biasAt: number | null = null;
  let trN = 0;
  let trSum = 0;
  let atr15: number | null = null;
  let prev15: number | null = null;

  const S: PattyState = {
    processed: -1,
    day: newDay(NaN, 0, 0),
    days: [],
    gaps: [],
    lvls: [],
    keys: [],
    arms: [],
    trades: [],
    taken: [],
    wins: 0,
    losses: 0,
    bes: 0,
    rSum: 0,
    blocked: 0,
    blockedTxt: "none",
    bias: -1,
    atr15: null,
  };
  let pends: Pend[] = [];
  const openMin = 9 * 60 + 30;
  const winEnd = R.win?.to ?? openMin + 20;

  const capGaps = (ti: number) => {
    const mine = S.gaps.filter((g) => g.tf === ti);
    if (mine.length > CAPG) S.gaps.splice(S.gaps.indexOf(mine[0]), 1);
  };
  const capLvls = (ti: number, isHigh: boolean) => {
    const mine = S.lvls.filter((l) => l.tf === ti && l.isHigh === isHigh);
    if (mine.length > CAPL) S.lvls.splice(S.lvls.indexOf(mine[0]), 1);
  };
  /** A candle's chart bar: the first at or after its open (one before the chart's bars, the first) */
  const indexOf = (time: number, upTo: number) => {
    let lo = 0;
    let hi = upTo + 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid].time < time) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo, upTo);
  };

  const end = forming ? bars.length - 1 : bars.length;
  for (let i = 0; i < end; i++) {
    const b = bars[i];
    const D0 = S.day;
    const cal = etCalendarDay(b.time);
    const minute = etMinuteOfDay(b.time);
    if (cal !== D0.day) {
      if (D0.pmHi !== null) {
        S.days.push(D0);
        while (S.days.length > R.days) S.days.shift();
      }
      S.day = newDay(cal, b.time + (openMin - minute) * 60, b.time + (winEnd - minute) * 60);
      S.keys = [];
      S.arms = [];
      pends = [];
    }
    const D = S.day;

    if (R.pm && minute >= R.pm.from && minute < R.pm.to) {
      if (D.pmT0 === null) {
        D.pmT0 = i;
        D.pmHi = b.high;
        D.pmLo = b.low;
      } else {
        D.pmHi = Math.max(D.pmHi!, b.high);
        D.pmLo = Math.min(D.pmLo!, b.low);
      }
    }

    const act = b.time >= D.openT && b.time < D.winEndT;
    if (act) {
      if (D.pmHi !== null) {
        if (b.high > D.pmHi && D.swHi === null) D.swHi = i;
        if (b.low < D.pmLo! && D.swLo === null) D.swLo = i;
      }
      D.cum += b.high - b.low;
      if (D.rHi === null) {
        D.openPx = b.open;
        D.rHi = b.high;
        D.rHiIdx = i;
        D.rLo = b.low;
        D.rLoIdx = i;
        D.hiBL = b.high;
        D.hiBLIdx = i;
        D.cumAtLow = D.cum;
        D.loBH = b.low;
        D.loBHIdx = i;
        D.cumAtHigh = D.cum;
      } else {
        if (b.high > D.rHi) {
          D.rHi = b.high;
          D.rHiIdx = i;
          D.loBH = D.rLo!;
          D.loBHIdx = D.rLoIdx;
          D.cumAtHigh = D.cum;
        }
        if (b.low < D.rLo!) {
          D.rLo = b.low;
          D.rLoIdx = i;
          D.hiBL = D.rHi;
          D.hiBLIdx = D.rHiIdx;
          D.cumAtLow = D.cum;
        }
      }
    }

    if (b.time >= D.winEndT) {
      S.keys = [];
      S.arms = [];
      pends = [];
    }

    // The higher timeframes' closed candles, each timeframe's gaps and swings from its last three
    for (let ti = 0; ti < HTF.length; ti++) {
      const fresh = feeds[ti].advance(b.time);
      if (!fresh.length) continue;
      if (ti === 1) {
        for (const c of fresh) {
          const tr = prev15 === null ? c.high - c.low : Math.max(c.high - c.low, Math.abs(c.high - prev15), Math.abs(c.low - prev15));
          prev15 = c.close;
          trN += 1;
          if (trN < 14) trSum += tr;
          else if (trN === 14) atr15 = (trSum + tr) / 14;
          else atr15 = (atr15! * 13 + tr) / 14;
        }
        S.atr15 = atr15;
      }
      if (ti === 2) {
        for (const c of fresh) {
          emaN += 1;
          if (emaN < R.biasLen) emaSum += c.close;
          else if (emaN === R.biasLen) ema = (emaSum + c.close) / R.biasLen;
          else ema = (2 / (R.biasLen + 1)) * c.close + (1 - 2 / (R.biasLen + 1)) * ema!;
          lastH1Close = c.close;
          biasAt = ema;
        }
        // Pine: b1c > b1e, so no EMA yet reads down
        S.bias = lastH1Close !== null && biasAt !== null && lastH1Close > biasAt ? 1 : -1;
      }
      const cl = feeds[ti].closed;
      if (cl.length < 3) continue;
      const [c3, c2, c1] = cl.slice(-3);
      if (R.gapOn[ti]) {
        if (c1.low > c3.high) {
          S.gaps.push({ tf: ti, bull: true, top: c1.low, bot: c3.high, t0: indexOf(c3.time, i), dead: false, keyed: false, used: false });
          capGaps(ti);
        }
        if (c1.high < c3.low) {
          S.gaps.push({ tf: ti, bull: false, top: c3.low, bot: c1.high, t0: indexOf(c3.time, i), dead: false, keyed: false, used: false });
          capGaps(ti);
        }
      }
      if (R.swingOn[ti]) {
        if (c2.high > c1.high && c2.high > c3.high) {
          S.lvls.push({ tf: ti, isHigh: true, px: c2.high, t0: indexOf(c2.time, i) });
          capLvls(ti, true);
        }
        if (c2.low < c1.low && c2.low < c3.low) {
          S.lvls.push({ tf: ti, isHigh: false, px: c2.low, t0: indexOf(c2.time, i) });
          capLvls(ti, false);
        }
      }
    }

    // Key levels: a gap traded into and held (from the open), a swing traded through; a gap closed through is gone
    const close1 = i > 0 ? bars[i - 1].close : b.close;
    for (let gi = S.gaps.length - 1; gi >= 0; gi--) {
      const g = S.gaps[gi];
      if (act && !g.keyed && !g.dead) {
        if (g.bull && b.low <= g.top && close1 >= g.top && b.close >= g.bot) {
          g.keyed = true;
          S.keys.push({ dir: 0, name: `${TF_NAME[g.tf]} FVG`, px: g.top, t: i, gap: g });
        } else if (!g.bull && b.high >= g.bot && close1 <= g.bot && b.close <= g.top) {
          g.keyed = true;
          S.keys.push({ dir: 1, name: `${TF_NAME[g.tf]} FVG`, px: g.bot, t: i, gap: g });
        }
      }
      if ((g.bull && b.close < g.bot) || (!g.bull && b.close > g.top)) {
        g.dead = true;
        S.gaps.splice(gi, 1);
      }
    }
    for (let li = S.lvls.length - 1; li >= 0; li--) {
      const lv = S.lvls[li];
      if (lv.isHigh ? b.high > lv.px : b.low < lv.px) {
        if (act) S.keys.push({ dir: lv.isHigh ? 1 : 0, name: `${TF_NAME[lv.tf]} ${lv.isHigh ? "high" : "low"}`, px: lv.px, t: i, gap: null });
        S.lvls.splice(li, 1);
      }
    }
    S.keys = S.keys.filter((k) => !k.gap?.dead);

    // Trades run from the bar after their entry
    let openN = 0;
    for (let ix = S.trades.length - 1; ix >= 0; ix--) {
      const t = S.trades[ix];
      const was = t.state;
      if (t.t0 < i && (was === 0 || was === 1)) {
        const stopNow = was === 1 ? t.entry : t.sl;
        const hitSl = t.dir === 1 ? b.low <= stopNow : b.high >= stopNow;
        const hitTp = t.dir === 1 ? b.high >= t.tp : b.low <= t.tp;
        const hitBe = t.beTrig !== null && (t.dir === 1 ? b.high >= t.beTrig : b.low <= t.beTrig);
        if (hitSl) t.state = was === 1 ? 3 : 4;
        else if (hitTp) t.state = 2;
        else if (was === 0 && hitBe) t.state = 1;
        else if (b.time >= t.holdAt) {
          t.state = 5;
          t.rExit = (t.dir * (b.close - t.entry)) / t.risk;
        }
      }
      let removed = false;
      if (was !== t.state && t.state >= 2) {
        const rr = tradeR(t);
        if (rr > 0.05) S.wins += 1;
        else if (rr < -0.05) S.losses += 1;
        else S.bes += 1;
        S.rSum += rr;
        t.exitBar = i;
        if (t.state === 4 && R.delStopped) {
          S.trades.splice(ix, 1);
          removed = true;
        }
      }
      if (!removed && (t.state === 0 || t.state === 1)) openN += 1;
    }

    for (let dr = 0; dr <= 1; dr++) {
      const bull = dr === 0;
      // The chart's own gap at the extreme of the opening leg, from the open: a down gap arms a long, an up gap a short
      if (i >= 2) {
        const b2 = bars[i - 2];
        const gapNow = bull ? b.high < b2.low : b.low > b2.high;
        if (act && gapNow && b2.time >= D.openT) {
          const gTop = bull ? b2.low : b.low;
          const gBot = bull ? b.high : b2.high;
          const inLeg = !R.legGap || (bull ? D.rLoIdx >= i - 1 : D.rHiIdx >= i - 1);
          if (inLeg && gTop - gBot >= R.gapMin * tick) {
            S.arms.push({ dir: dr, top: gTop, bot: gBot, t0: i - 2, used: false });
            const mine = S.arms.filter((a) => a.dir === dr);
            if (mine.length > CAPA) S.arms.splice(S.arms.indexOf(mine[0]), 1);
          }
        }
      }

      const mineKeys = S.keys.filter((k) => k.dir === dr);
      const keyTxt = mineKeys.map((k) => k.name).join(" + ");
      if (act && mineKeys.length && S.arms.length) {
        let np: Pend | null = null;
        for (const a of S.arms) {
          if (a.dir !== dr || a.used) continue;
          if (bull ? b.close > a.top : b.close < a.bot) {
            a.used = true;
            np ??= { dir: dr, gTop: a.top, gBot: a.bot, gT0: a.t0, invClose: b.close, body: Math.abs(b.close - b.open), rng: b.high - b.low, wait: R.extra, fresh: true, keyTxt };
          }
        }
        if (np) pends.push(np);
      }

      let rp: Pend | null = null;
      for (let pj = pends.length - 1; pj >= 0; pj--) {
        const p = pends[pj];
        if (p.dir !== dr) continue;
        if (p.fresh) {
          p.fresh = false;
          if (p.wait <= 0) {
            rp = p;
            pends.splice(pj, 1);
          }
        } else if (!(bull ? b.close > p.gTop : b.close < p.gBot)) pends.splice(pj, 1);
        else {
          p.wait -= 1;
          if (p.wait <= 0) {
            if (bull ? b.close > p.invClose : b.close < p.invClose) rp = p;
            pends.splice(pj, 1);
          }
        }
      }
      if (!rp) continue;

      const inWin = R.win !== null && minute >= R.win.from && minute < R.win.to;
      let why = "";
      if (!(inWin && act)) why = "outside entry window";
      else if (R.maxDay > 0 && D.trades >= R.maxDay) why = "max trades a day";
      else if (openN >= R.maxOpen) why = "trade already open";
      else why = gate(R, D, S, bull, rp.body, rp.rng, atrV[i]);
      const entry = b.close;
      const ext = bull ? D.rLo! : D.rHi!;
      const sl = bull ? ext - R.stopBuf * tick : ext + R.stopBuf * tick;
      const risk = bull ? entry - sl : sl - entry;
      if (!why && risk < 2 * tick) why = "stop too small";
      if (!why && R.maxSl > 0 && risk > R.maxSl) why = "stop too wide";
      if (why) {
        S.blocked += 1;
        S.blockedTxt = `${bull ? "long" : "short"} · ${why}`;
        continue;
      }
      const tg = targets(R, S, bull, entry, risk);
      const t: PattyTrade = {
        dir: bull ? 1 : -1,
        entry,
        sl,
        tp: tg.tp,
        tpName: tg.tpName,
        beTrig: tg.be,
        beName: tg.beName,
        risk,
        t0: i,
        holdAt: b.time + (R.hold * 60 - minute) * 60,
        state: 0,
        exitBar: null,
        rExit: null,
        contracts: pointValue > 0 ? Math.floor(R.riskUsd / (risk * pointValue)) : 0,
        keyTxt: rp.keyTxt,
        gTop: rp.gTop,
        gBot: rp.gBot,
        gT0: rp.gT0,
        legFrom: bull ? { x: D.hiBLIdx, y: D.hiBL } : { x: D.loBHIdx, y: D.loBH },
        legTo: bull ? { x: D.rLoIdx, y: D.rLo! } : { x: D.rHiIdx, y: D.rHi! },
      };
      S.trades.push(t);
      S.taken.push(t);
      openN += 1;
      D.trades += 1;
      // Each tapped level is used once
      for (const k of S.keys) if (k.dir === dr && k.gap) k.gap.used = true;
      S.keys = S.keys.filter((k) => k.dir !== dr);
      S.arms = S.arms.filter((a) => a.dir !== dr);
      pends = pends.filter((p) => p.dir !== dr);
      while (S.trades.length > R.tradesShown) S.trades.shift();
    }
    S.processed = i;
  }
  return S;
}

/** A trade's result in R: the target's R, 0 stopped at entry, −1 stopped, else where it closed at the time exit */
export function tradeR(t: PattyTrade): number {
  return t.state === 2 ? Math.abs(t.tp - t.entry) / t.risk : t.state === 3 ? 0 : t.state === 4 ? -1 : (t.rExit ?? 0);
}

/** Filtered's checks, the first that fails ("" when none) */
function gate(R: Rules, D: PattyDay, S: PattyState, bull: boolean, body: number, rng: number, atrNow: number | null): string {
  if (!R.filt) return "";
  const legN = bull ? D.hiBL - D.rLo! : D.rHi! - D.loBH;
  const legS = bull ? D.cumAtLow : D.cumAtHigh;
  const eff = legS > 0 ? legN / legS : 0;
  if (R.fBias && (bull ? S.bias !== 1 : S.bias !== -1)) return "1H bias against";
  // As in the Pine, a check against an ATR not yet known passes (a comparison with na is false)
  if (R.fPm && (D.pmHi === null || (S.atr15 !== null && D.pmHi - D.pmLo! > R.pmMax * S.atr15))) return "premarket range wide";
  if (R.fSweep && (bull ? D.swLo === null : D.swHi === null)) return "no premarket sweep";
  if (R.fDisp && ((atrNow !== null && body < R.disp * atrNow) || body < (R.bodyPct / 100) * rng)) return "weak inversion candle";
  if (R.fLeg && eff < R.eff) return "choppy leg";
  return "";
}

/** The nearest key level at least Min R away (else Fixed R), and a nearer one past Min BE R for the stop to entry */
function targets(R: Rules, S: PattyState, bull: boolean, entry: number, risk: number) {
  const cands: { px: number; name: string }[] = [];
  for (const g of S.gaps) {
    const edge = bull ? g.bot : g.top;
    if (bull ? edge > entry : edge < entry) cands.push({ px: edge, name: `${TF_NAME[g.tf]} FVG` });
  }
  for (const lv of S.lvls) {
    if (bull ? lv.isHigh && lv.px > entry : !lv.isHigh && lv.px < entry) cands.push({ px: lv.px, name: `${TF_NAME[lv.tf]} ${lv.isHigh ? "high" : "low"}` });
  }
  let tp: number | null = null;
  let tpD = Infinity;
  let tpName = "";
  if (R.tpLevel) {
    for (const c of cands) {
      const d = Math.abs(c.px - entry);
      if (d >= R.minR * risk && d < tpD) {
        tpD = d;
        tp = c.px;
        tpName = c.name;
      }
    }
  }
  if (tp === null) {
    tpD = R.fixedR * risk;
    tp = bull ? entry + tpD : entry - tpD;
    tpName = "fixed R";
  }
  let be: number | null = null;
  let beD = Infinity;
  let beName = "";
  if (R.be) {
    for (const c of cands) {
      const d = Math.abs(c.px - entry);
      if (d >= R.minBeR * risk && d < tpD && d < beD) {
        beD = d;
        be = c.px;
        beName = c.name;
      }
    }
  }
  return { tp, tpName, be, beName };
}

const inputs: InputSpec[] = [
  { key: "preset", label: "Rules", type: "select", group: "Model", options: [{ value: "core", label: "Core" }, { value: "filtered", label: "Filtered" }], hint: "Core: a key level tap after the open, then a gap inversion in the window. Filtered: also the checks below." },
  { key: "mode", label: "Display", type: "select", group: "Model", options: [{ value: "minimal", label: "Minimal" }, { value: "full", label: "Full" }], hint: "Full: more levels a side, earlier sessions and the opening leg." },
  { key: "pmStart", label: "Premarket from (ET)", type: "time", group: "Model" },
  { key: "pmEnd", label: "Premarket to (ET)", type: "time", group: "Model" },
  { key: "winStart", label: "Entries from (ET)", type: "time", group: "Model" },
  { key: "winEnd", label: "Entries to (ET)", type: "time", group: "Model", hint: "Taps, gaps and the leg are tracked from 09:30 to here." },
  { key: "g5", label: "5m gaps", type: "boolean", group: "Model" },
  { key: "g15", label: "15m gaps", type: "boolean", group: "Model" },
  { key: "g60", label: "1H gaps", type: "boolean", group: "Model" },
  { key: "g240", label: "4H gaps", type: "boolean", group: "Model" },
  { key: "s5", label: "5m swings", type: "boolean", group: "Model" },
  { key: "s60", label: "1H swings", type: "boolean", group: "Model" },

  { key: "gapMin", label: "Min chart gap (ticks)", type: "number", min: 0, max: 400, step: 1, group: "Entry", hint: "0 is off." },
  { key: "legGap", label: "Gap inside the opening leg", type: "boolean", group: "Entry", hint: "The gap forms at the opening move's extreme, within a bar of it." },
  { key: "extra", label: "Extra confirm candles", type: "number", min: 0, max: 2, step: 1, group: "Entry", hint: "Bars that keep closing past the gap first; the last beyond the inversion close." },
  { key: "maxDay", label: "Max trades a day", type: "number", min: 0, max: 10, step: 1, group: "Entry", hint: "0 is off." },
  { key: "maxOpen", label: "Max open trades", type: "number", min: 1, max: 5, step: 1, group: "Entry" },

  { key: "fBias", label: "1H bias agrees", type: "boolean", group: "Filtered", hint: "The last closed 1H bar against its EMA." },
  { key: "biasLen", label: "1H EMA length", type: "number", min: 5, max: 200, step: 1, group: "Filtered" },
  { key: "fPm", label: "Compact premarket", type: "boolean", group: "Filtered" },
  { key: "pmMax", label: "Max premarket range (× 15m ATR)", type: "number", min: 0.5, max: 20, step: 0.5, group: "Filtered" },
  { key: "fSweep", label: "Premarket sweep first", type: "boolean", group: "Filtered", hint: "Longs need the premarket low taken after the open, shorts the high." },
  { key: "fDisp", label: "Strong inversion candle", type: "boolean", group: "Filtered" },
  { key: "disp", label: "Min body (× ATR)", type: "number", min: 0, max: 5, step: 0.1, group: "Filtered" },
  { key: "bodyPct", label: "Min body (% of range)", type: "number", min: 0, max: 100, step: 5, group: "Filtered" },
  { key: "fLeg", label: "Clean opening leg", type: "boolean", group: "Filtered", hint: "The leg's net travel over the bars' summed ranges since the open." },
  { key: "eff", label: "Min leg efficiency", type: "number", min: 0, max: 1, step: 0.05, group: "Filtered" },

  { key: "stopBuf", label: "Stop buffer (ticks)", type: "number", min: 0, max: 100, step: 1, group: "Risk" },
  { key: "maxSl", label: "Max stop (points)", type: "number", min: 0, max: 1000, step: 1, group: "Risk", hint: "0 is off." },
  { key: "tpMode", label: "Target", type: "select", group: "Risk", options: [{ value: "level", label: "Level" }, { value: "fixed", label: "Fixed R" }], hint: "Level: the nearest key level at least Min R away, else Fixed R." },
  { key: "minR", label: "Min R to a level", type: "number", min: 0.5, max: 10, step: 0.5, group: "Risk" },
  { key: "fixedR", label: "Fixed R", type: "number", min: 0.5, max: 10, step: 0.5, group: "Risk" },
  { key: "be", label: "Stop to entry at the next level", type: "boolean", group: "Risk" },
  { key: "minBeR", label: "Min R to the BE level", type: "number", min: 0, max: 5, step: 0.05, group: "Risk" },
  { key: "riskUsd", label: "Risk per trade $", type: "number", min: 1, max: 100000, step: 50, group: "Risk" },
  { key: "hold", label: "Close open trades at (hour, ET)", type: "number", min: 10, max: 16, step: 1, group: "Risk" },

  { key: "longColor", label: "Long", type: "color", group: "Look" },
  { key: "shortColor", label: "Short", type: "color", group: "Look" },
  { key: "inkColor", label: "Lines", type: "color", allowAuto: true, group: "Look" },
  { key: "beColor", label: "BE", type: "color", group: "Look" },
  { key: "boxColor", label: "Boxes", type: "color", group: "Look" },
  { key: "boxTr", label: "Box transparency (%)", type: "number", min: 0, max: 100, step: 5, group: "Look" },
  { key: "textSize", label: "Text size", type: "select", group: "Look", options: ["Tiny", "Small", "Normal", "Large", "Huge"].map((s) => ({ value: s.toLowerCase(), label: s })) },
  { key: "labels", label: "Labels", type: "boolean", group: "Look" },
  { key: "prices", label: "Prices in labels", type: "boolean", group: "Look" },

  { key: "entriesOnly", label: "Entries only", type: "boolean", group: "Layers", hint: "Hides ranges, gaps, swings and the table." },
  { key: "showPm", label: "Premarket range", type: "boolean", group: "Layers" },
  { key: "showGaps", label: "Key gaps", type: "boolean", group: "Layers" },
  { key: "showSwings", label: "Swing levels", type: "boolean", group: "Layers" },
  { key: "showPending", label: "Pending setup", type: "boolean", group: "Layers" },
  { key: "showLeg", label: "Leg line (Full)", type: "boolean", group: "Layers" },
  { key: "reach", label: "Level reach (bars)", type: "number", min: 20, max: 2000, step: 10, group: "Layers" },
  { key: "perSide", label: "Levels per side (Full)", type: "number", min: 1, max: 8, step: 1, group: "Layers" },
  { key: "days", label: "Sessions kept (Full)", type: "number", min: 1, max: 10, step: 1, group: "Layers" },
  { key: "tradesShown", label: "Trades shown", type: "number", min: 1, max: 50, step: 1, group: "Layers" },
  { key: "hideAbove", label: "Hide above timeframe", type: "select", group: "Layers", options: ["1m", "2m", "3m", "5m", "10m", "15m"].map((v) => ({ value: v, label: v })) },

  { key: "fvgBox", label: "iFVG box on entries", type: "boolean", group: "iFVG box" },
  { key: "fvgText", label: "Text", type: "boolean", group: "iFVG box", hint: "Writes iFVG inside the box." },
  { key: "fvgExt", label: "Extend after entry (bars)", type: "number", min: 0, max: 100, step: 1, group: "iFVG box" },

  { key: "slLine", label: "SL line", type: "boolean", group: "Trade lines" },
  { key: "tpLine", label: "TP line", type: "boolean", group: "Trade lines" },
  { key: "riskText", label: "SL / TP text", type: "boolean", group: "Trade lines" },
  { key: "oldRisk", label: "SL / TP on closed trades", type: "boolean", group: "Trade lines" },
  { key: "delStopped", label: "Delete stopped-out setups", type: "boolean", group: "Trade lines", hint: "Trades at the target, break-even or a time exit stay." },
  { key: "sizing", label: "Sizing on entry label", type: "boolean", group: "Trade lines" },

  { key: "table", label: "Table", type: "boolean", group: "Panel" },
  { key: "compact", label: "Compact table", type: "boolean", group: "Panel" },
  { key: "corner", label: "Table corner", type: "select", group: "Panel", options: [{ value: "top-right", label: "Top right" }, { value: "bottom-right", label: "Bottom right" }, { value: "bottom-left", label: "Bottom left" }] },
];

const defaults: Params = {
  preset: "core",
  mode: "minimal",
  pmStart: "09:00",
  pmEnd: "09:30",
  winStart: "09:30",
  winEnd: "09:50",
  g5: true,
  g15: true,
  g60: true,
  g240: true,
  s5: true,
  s60: true,
  gapMin: 0,
  legGap: true,
  extra: 0,
  maxDay: 2,
  maxOpen: 1,
  fBias: true,
  biasLen: 50,
  fPm: true,
  pmMax: 2.5,
  fSweep: true,
  fDisp: true,
  disp: 1,
  bodyPct: 50,
  fLeg: true,
  eff: 0.35,
  stopBuf: 2,
  maxSl: 0,
  tpMode: "level",
  minR: 1,
  fixedR: 1,
  be: true,
  minBeR: 0.25,
  riskUsd: 300,
  hold: 11,
  longColor: "#2962ff",
  shortColor: "#f23645",
  inkColor: AUTO_COLOR,
  beColor: "#ff9800",
  boxColor: "#787b86",
  boxTr: 85,
  textSize: "small",
  labels: true,
  prices: false,
  entriesOnly: false,
  showPm: true,
  showGaps: true,
  showSwings: true,
  showPending: true,
  showLeg: true,
  reach: 120,
  perSide: 2,
  days: 3,
  tradesShown: 10,
  hideAbove: "5m",
  fvgBox: true,
  fvgText: false,
  fvgExt: 4,
  slLine: true,
  tpLine: true,
  riskText: true,
  oldRisk: false,
  delStopped: true,
  sizing: false,
  table: true,
  compact: false,
  corner: "top-right",
};

const TEXT_SIZE: Record<string, number> = { tiny: 9, small: 10, normal: 12, large: 14, huge: 18 };
const DOTS = [2, 3];
const DASH = [6, 4];

export const pattySwingIndicator: IndicatorDefinition = {
  id: PATTY_ID,
  name: "PSwingPlus",
  description:
    "arleay's PattySwingPlus: the 09:00-09:30 premarket range, a key level tapped after the 09:30 open (an unfilled 5m-4H gap or a 5m or 1H swing), then a chart gap at the opening move's extreme closed through: PB+ or PB−, to 09:50. Stop past the leg's extreme, target the nearest level at least 1R away. Ported from its MPL-2.0 Pine; the higher timeframes are built from the chart's bars.",
  inputs,
  defaults,
  summary: (params) => [params.preset === "filtered" ? "Filtered" : "Core", params.mode === "full" ? "Full" : null].filter(Boolean).join(" · "),
  // A chart that does not divide 5m (2m, 3m) builds its higher timeframes from 1m bars, as TradingView reads its own
  lowerTimeframe: (chart) => (timeframeSeconds(chart) < 300 && 300 % timeframeSeconds(chart) !== 0 ? "1m" : null),

  compute(ctx, params) {
    const { palette, symbol } = ctx;
    const chartSec = timeframeSeconds(ctx.timeframe);
    const hideSec = timeframeSeconds(String(params.hideAbove || "5m") as Timeframe);
    const ink = resolveColor(params.inkColor, palette);
    const tables: TableOutput[] = [];
    const position = (["top-right", "bottom-right", "bottom-left"].includes(String(params.corner)) ? params.corner : "top-right") as TableOutput["position"];
    const showTable = params.table !== false && params.entriesOnly !== true;
    if (chartSec > hideSec) {
      if (params.table !== false) tables.push({ position, rows: [[{ text: "PSwingPlus", bold: true, color: palette.text }, { text: `use a 1m to ${hideSec / 60}m chart`, color: palette.muted }]] });
      return { tables };
    }
    const start = recentStart(ctx.bars);
    const bars = start ? ctx.bars.slice(start) : ctx.bars;
    if (bars.length < 4) return {};
    const last = bars.length - 1;
    const now = ctx.now ?? Date.now() / 1000;
    const S = pattyRun(bars, ctx.timeframe, symbol, params, isForming(bars[last].time, ctx.timeframe, now), ctx.lower);
    const D = S.day;
    const full = params.mode === "full";
    const labelsOn = params.labels !== false;
    const prices = params.prices === true;
    const size = TEXT_SIZE[String(params.textSize)] ?? 10;
    const px = (p: number) => formatPrice(p, symbol);
    const longC = String(params.longColor);
    const shortC = String(params.shortColor);
    const beC = String(params.beColor);
    const boxC = String(params.boxColor);
    const boxA = 1 - Math.max(0, Math.min(100, num(params.boxTr, 85))) / 100;
    const time = bars[last].time;
    const close = bars[last].close;
    const rightT = last + 8;
    const leftT = last - Math.max(20, num(params.reach, 120));
    const drawings: Drawing[] = [];
    const tag = (x: number, y: number, text: string, color: string, hint: string[]): LabelDrawing => ({ kind: "label", x, y, text, color, align: "left", baseline: "middle", size, bold: false, hint });
    /** The bar at or after `t`, or past the last bar by the bars it is away */
    const xOf = (t: number) => {
      if (t > time) return last + Math.ceil((t - time) / chartSec);
      let lo = 0;
      let hi = last;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (bars[mid].time < t) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    // Trades: the entry line and label, the gap closed through, SL, TP and BE, the opening leg (Full)
    const usedY: number[] = [];
    const minGap = Math.max((S.atr15 ?? 0) * 0.3, 8 * symbol.tickSize);
    const free = (y: number) => {
      if (usedY.some((u) => Math.abs(u - y) < minGap)) return false;
      usedY.push(y);
      return true;
    };
    for (const t of S.trades) {
      if (t.state === 0 || t.state === 1) usedY.push(t.entry, t.sl, t.tp, ...(t.beTrig !== null ? [t.beTrig] : []));
    }
    for (const t of S.trades) {
      const open = t.state === 0 || t.state === 1;
      const x2 = t.exitBar ?? S.processed + 4;
      const c = t.dir === 1 ? longC : shortC;
      const stopped = t.state === 4;
      const sig = t.dir === 1 ? "PB+" : "PB−";
      const r = tradeR(t);
      const result = open ? null : `${t.state === 2 ? "target" : t.state === 3 ? "stopped at entry" : stopped ? "stop" : "time exit"} ${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`;
      const tip = [
        `${sig} ${t.dir === 1 ? "long" : "short"} · ${clock(bars[t.t0].time)}`,
        `Key level: ${t.keyTxt}`,
        `Gap closed through: ${px(t.gBot)} - ${px(t.gTop)}`,
        `Entry ${px(t.entry)}`,
        `Stop ${px(t.sl)} (${t.risk.toFixed(1)} pts past the leg's extreme)`,
        `Target ${px(t.tp)} (${(Math.abs(t.tp - t.entry) / t.risk).toFixed(1)}R, ${t.tpName})`,
        ...(t.beTrig !== null ? [`BE at ${t.beName} ${px(t.beTrig)}`] : []),
        `${t.contracts} contracts = $${Math.round(t.contracts * t.risk * (symbol.tickValue / symbol.tickSize))}`,
        ...(result ? [`Result: ${result}`] : []),
        "A chart mark: no order is placed.",
      ];
      const lineC = stopped ? palette.muted : c;
      drawings.push({ kind: "line", x1: t.t0, y1: t.entry, x2, y2: t.entry, color: lineC, width: 2 });
      if (labelsOn) {
        const sizing = params.sizing === true ? ` ${t.contracts} contracts = $${Math.round(t.contracts * t.risk * (symbol.tickValue / symbol.tickSize))}` : "";
        drawings.push({ ...tag(x2, t.entry, sig + sizing + (result && !open ? ` ${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(1)}R` : ""), lineC, tip), bold: true });
      }
      if (params.fvgBox !== false) {
        const fc = withAlpha(c, boxA);
        drawings.push({ kind: "box", x1: t.gT0, x2: t.t0 + Math.max(0, num(params.fvgExt, 4)), top: t.gTop, bottom: t.gBot, fill: fc });
        if (params.fvgText === true) drawings.push({ kind: "label", x: t.gT0, y: t.gTop, text: "iFVG", color: c, align: "left", baseline: "top", size: 9, bold: false });
      }
      if (params.showLeg !== false && full && t.legFrom.x >= 0) {
        drawings.push({ kind: "line", x1: t.legFrom.x, y1: t.legFrom.y, x2: t.legTo.x, y2: t.legTo.y, color: withAlpha(ink, 0.6), width: 1, dash: DOTS });
      }
      if (!open && params.oldRisk !== true) continue;
      const riskText = params.riskText !== false && labelsOn;
      if (params.slLine !== false) {
        drawings.push({ kind: "line", x1: t.t0, y1: t.sl, x2, y2: t.sl, color: ink, width: 1, dash: DOTS });
        if (riskText) drawings.push(tag(x2, t.sl, `SL${prices ? ` ${px(t.sl)}` : ""}`, ink, [`Stop ${px(t.sl)}`]));
      }
      if (params.tpLine !== false) {
        drawings.push({ kind: "line", x1: t.t0, y1: t.tp, x2, y2: t.tp, color: ink, width: 1, dash: DOTS });
        if (riskText) drawings.push(tag(x2, t.tp, `TP ${(Math.abs(t.tp - t.entry) / t.risk).toFixed(1)}R · ${t.tpName}${prices ? ` ${px(t.tp)}` : ""}`, ink, [`Target ${px(t.tp)}`]));
      }
      if (t.beTrig !== null) {
        const hit = t.state === 1 || t.state === 3;
        drawings.push({ kind: "line", x1: t.t0, y1: t.beTrig, x2, y2: t.beTrig, color: hit ? beC : withAlpha(beC, 0.6), width: 1, dash: DOTS });
        if (riskText) drawings.push(tag(x2, t.beTrig, hit ? "BE hit" : `BE at ${t.beName}${prices ? ` ${px(t.beTrig)}` : ""}`, beC, [hit ? `Level reached, stop moved to entry ${px(t.entry)}` : `Stop moves to entry at ${px(t.beTrig)}`]));
      }
    }

    // The pending setup: the key level tapped, the armed gaps and the close that would enter
    const live = time < D.winEndT;
    if (params.showPending !== false && live) {
      for (let dr = 0; dr <= 1; dr++) {
        const bull = dr === 0;
        const pc = bull ? longC : shortC;
        const keys = S.keys.filter((k) => k.dir === dr);
        if (!keys.length) continue;
        const kTxt = keys.map((k) => k.name).join(" + ");
        if (labelsOn) {
          drawings.push({
            kind: "label",
            x: keys[0].t,
            y: keys[0].px,
            text: `PB${bull ? "+" : "−"}? ${keys[0].name}${keys.length > 1 ? ` +${keys.length - 1}` : ""}`,
            color: pc,
            align: "center",
            baseline: bull ? "top" : "bottom",
            dy: bull ? 4 : -4,
            size,
            bold: false,
            hint: [`Key levels tapped: ${kTxt}`, "Waiting for a gap inversion."],
          });
        }
        let trig: number | null = null;
        for (const a of S.arms) {
          if (a.dir !== dr || a.used) continue;
          drawings.push({ kind: "box", x1: Math.max(a.t0, leftT), x2: rightT, top: a.top, bottom: a.bot, fill: withAlpha(pc, 0.08), border: withAlpha(pc, 0.5), borderWidth: 1, dash: DASH });
          const edge = bull ? a.top : a.bot;
          if (trig === null || (bull ? edge < trig : edge > trig)) trig = edge;
        }
        if (trig !== null) {
          drawings.push({ kind: "line", x1: Math.max(last - 30, leftT), y1: trig, x2: rightT, y2: trig, color: pc, width: 2, dash: DASH });
          if (labelsOn && free(trig)) {
            drawings.push(tag(rightT, trig, `PB${bull ? "+" : "−"}? close ${bull ? "above" : "below"}${prices ? ` ${px(trig)}` : ""}`, pc, [`Armed gap: a close ${bull ? "above" : "below"} ${px(trig)} enters`, `Key levels: ${kTxt}`]));
          }
        }
        if (params.showLeg !== false && full && D.rLo !== null) {
          drawings.push(
            bull
              ? { kind: "line", x1: D.hiBLIdx, y1: D.hiBL, x2: D.rLoIdx, y2: D.rLo, color: withAlpha(ink, 0.5), width: 1, dash: DASH }
              : { kind: "line", x1: D.loBHIdx, y1: D.loBH, x2: D.rHiIdx, y2: D.rHi!, color: withAlpha(ink, 0.5), width: 1, dash: DASH },
          );
        }
      }
    }

    if (params.entriesOnly !== true) {
      // The premarket range, its high and low to where they were swept, and the open
      const drawDay = (dd: PattyDay, cur: boolean) => {
        if (params.showPm === false) return;
        if (dd.pmHi !== null && dd.pmT0 !== null) {
          const openX = xOf(dd.openT);
          drawings.push({ kind: "box", x1: dd.pmT0, x2: openX, top: dd.pmHi, bottom: dd.pmLo!, fill: withAlpha(boxC, Math.min(boxA, 0.1)) });
          for (const q of [0, 1]) {
            const lp = q === 0 ? dd.pmHi : dd.pmLo!;
            const sw = q === 0 ? dd.swHi : dd.swLo;
            drawings.push({ kind: "line", x1: dd.pmT0, y1: lp, x2: sw ?? xOf(dd.winEndT), y2: lp, color: withAlpha(ink, 0.75), width: 1, dash: DOTS });
            const swept = sw === null ? "" : " $$$";
            const text = full ? `${q === 0 ? "PM high" : "PM low"}${swept}` : `${q === 0 ? "PM" : ""}${sw === null ? "" : q === 0 ? " $$$" : "$$$"}`;
            if (labelsOn && text) {
              drawings.push({
                kind: "label",
                x: dd.pmT0,
                y: lp,
                text: text + (prices ? ` ${px(lp)}` : ""),
                color: ink,
                align: "right",
                baseline: "middle",
                size,
                bold: false,
                hint: [`Premarket range ${px(dd.pmLo!)} - ${px(dd.pmHi)}`, ...(sw !== null ? [`${q === 0 ? "High" : "Low"} swept ${clock(bars[sw].time)}`] : [])],
              });
            }
          }
        }
        if (dd.openPx !== null) {
          const x1 = xOf(dd.openT);
          const x2 = xOf(dd.winEndT);
          drawings.push({ kind: "line", x1, y1: dd.openPx, x2, y2: dd.openPx, color: withAlpha(ink, 0.5), width: 1, dash: DOTS });
          if (labelsOn && cur && full) drawings.push(tag(x2, dd.openPx, "open", ink, [`Open ${px(dd.openPx)}`]));
        }
      };
      if (full) for (const dd of S.days) drawDay(dd, false);
      drawDay(D, true);

      // The nearest unfilled gaps each side (every tapped one while the window is open)
      const nSide = full ? Math.max(1, num(params.perSide, 2)) + 3 : 1;
      if (params.showGaps !== false) {
        const picked = new Set<Gap>();
        for (const above of [false, true]) {
          const side = S.gaps.filter((g) => (g.top + g.bot) / 2 > close === above).sort((a, b) => Math.abs((a.top + a.bot) / 2 - close) - Math.abs((b.top + b.bot) / 2 - close));
          for (const g of side.slice(0, nSide)) picked.add(g);
        }
        for (const ph of [0, 1]) {
          for (const g of S.gaps) {
            const isKey = g.keyed && !g.used && live;
            if (isKey !== (ph === 0) || !(isKey || picked.has(g))) continue;
            const gc = isKey ? (g.bull ? longC : shortC) : boxC;
            const x0 = Math.max(g.t0, leftT);
            const mid = (g.top + g.bot) / 2;
            const edge = mid > close ? g.bot : g.top;
            const labY = isKey || full ? mid : edge;
            if (isKey || full) {
              drawings.push({ kind: "box", x1: x0, x2: rightT, top: g.top, bottom: g.bot, fill: withAlpha(gc, isKey ? Math.min(boxA, 0.1) : boxA), border: isKey ? withAlpha(gc, 0.7) : undefined, borderWidth: 1 });
              drawings.push({ kind: "line", x1: x0, y1: mid, x2: rightT, y2: mid, color: withAlpha(ink, 0.4), width: 1, dash: DOTS });
            } else {
              drawings.push({ kind: "line", x1: x0, y1: edge, x2: rightT, y2: edge, color: withAlpha(ink, 0.75), width: 1, dash: DOTS });
            }
            if (labelsOn && free(labY)) {
              drawings.push(tag(rightT, labY, `${TF_NAME[g.tf]} FVG${isKey ? " · tapped" : ""}${prices ? ` ${px(g.bot)}-${px(g.top)}` : ""}`, isKey ? gc : ink, [`${g.bull ? "Bullish" : "Bearish"} ${TF_NAME[g.tf]} gap, unfilled`, `${px(g.bot)} - ${px(g.top)}`]));
            }
          }
        }
      }

      // The nearest untaken swings each side
      if (params.showSwings !== false) {
        for (const isHigh of [false, true]) {
          const side = S.lvls.filter((l) => l.isHigh === isHigh).sort((a, b) => Math.abs(a.px - close) - Math.abs(b.px - close));
          for (const lv of side.slice(0, nSide)) {
            drawings.push({ kind: "line", x1: Math.max(lv.t0, leftT), y1: lv.px, x2: rightT, y2: lv.px, color: withAlpha(ink, 0.75), width: 1, dash: DOTS });
            if (labelsOn && free(lv.px)) drawings.push(tag(rightT, lv.px, `${TF_NAME[lv.tf]} ${isHigh ? "high" : "low"}${prices ? ` ${px(lv.px)}` : ""}`, ink, [`${TF_NAME[lv.tf]} swing ${isHigh ? "high" : "low"} ${px(lv.px)}, not taken`]));
          }
        }
      }
    }

    if (showTable) tables.push(panel(S, params, palette.text, palette.muted, time, position));

    return { drawings: shiftDrawings(drawings, start), tables, rightPadding: 20 };
  },
};

/** The setup panel: the stage, the key levels, today's count, the premarket, the 1H bias, the record and what was blocked */
function panel(S: PattyState, params: Params, text: string, muted: string, time: number, position: TableOutput["position"]): TableOutput {
  const D = S.day;
  const kL = S.keys.filter((k) => k.dir === 0).length;
  const kS = S.keys.length - kL;
  const aL = S.arms.filter((a) => !a.used && a.dir === 0).length;
  const aS = S.arms.filter((a) => !a.used && a.dir === 1).length;
  const counts = new Map<string, number>();
  for (const k of S.keys) {
    const name = `${k.dir === 0 ? "L" : "S"} ${k.name}`;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const keyList = [...counts].map(([n, c]) => (c > 1 ? `${n} x${c}` : n)).join(", ");
  const open = S.trades.some((t) => t.state === 0 || t.state === 1);
  let stage: string;
  if (open) stage = "in trade";
  else if (time < D.openT) stage = "before the open";
  else if (time >= D.winEndT) stage = "window closed";
  else {
    const l = kL ? `long ${aL ? "armed" : "tapped"}` : "";
    const s = kS ? `short ${aS ? "armed" : "tapped"}` : "";
    stage = [l, s].filter(Boolean).join(" · ") || "waiting for a tap";
  }
  const maxDay = Math.max(0, Math.round(num(params.maxDay, 2)));
  const pm = D.pmHi === null ? "none" : `${(D.pmHi - D.pmLo!).toFixed(1)} pts${D.swHi !== null ? " · high swept" : ""}${D.swLo !== null ? " · low swept" : ""}`;
  const done = S.wins + S.losses + S.bes;
  const rec = done ? `${S.wins}W ${S.losses}L ${S.bes}BE · ${(S.rSum / done).toFixed(2)}R avg` : "none yet";
  const used = params.preset === "filtered" && params.fBias !== false;
  const rows: [string, string][] = [
    ["Setup", stage],
    ["Key level", keyList || "none yet"],
    ["Today", `${D.trades}${maxDay > 0 ? ` / ${maxDay}` : ""}`],
    ["Premarket", pm],
    ["1H bias", `${S.bias === 1 ? "up" : "down"}${used ? "" : " (not used)"}`],
    ["Record", rec],
    ["Blocked", `${S.blocked} · ${S.blockedTxt}`],
  ];
  const shown = params.compact === true ? rows.slice(0, 3) : rows;
  return {
    position,
    size: 10,
    rows: [
      [{ text: "▾ PSwingPlus", bold: true, color: text }, { text: params.preset === "filtered" ? "Filtered" : "Core", color: muted }],
      ...shown.map(([k, v]) => [{ text: k, color: muted }, { text: v, color: text }]),
      [{ text: "Credit", color: muted }, { text: "free · @arleaynt on X", color: text }],
    ],
    fold: { key: PATTY_ID, rows: [[{ text: `▸ PSwingPlus · ${stage}`, color: text }]] },
  };
}
