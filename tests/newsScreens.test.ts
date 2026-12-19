import { describe, expect, it } from "vitest";
import { calloutsDue, chipNews, chipText, newsNearText, newsTone, newsWarning, untilText } from "@/components/chart/NewsParts";
import { newsInView, newsTag } from "@/components/chart/newsLayer";
import { tradeCuts, tradeNews, type RunTrade } from "@/lib/backtest/report";
import { newsLinesOn } from "@/lib/chartLook";
import { newsMoments, type NewsEvent } from "@/lib/news/news";
import { et } from "./helpers";

// US red news on the screens (5 Dec 2026, brought over from the private app this edition came from): the chip, the callouts, the line
// before placing, the journal's line and the backtest's cut

const red = (at: number, title: string): NewsEvent => ({ at, title, impact: "high" });
// CPI on Tue 15 Sep 2026 at 08:30, FOMC on Wed 16 Sep at 14:00
const moments = newsMoments([red(et(15, 8, 30), "CPI m/m"), red(et(15, 8, 30), "Core CPI m/m"), red(et(16, 14), "FOMC Statement")]);
const cpi = moments[0];

describe("the news chip", () => {
  it("counts down to the next, and colours by how close", () => {
    expect(untilText(42 * 60)).toBe("in 42m");
    expect(untilText(130 * 60)).toBe("in 2h 10m");
    expect(newsTone(cpi, et(15, 7))).toBe("far");
    expect(newsTone(cpi, et(15, 7, 45))).toBe("soon");
    expect(newsTone(cpi, et(15, 8, 20))).toBe("near");
    expect(newsTone(cpi, et(15, 8, 30))).toBe("now");
  });

  it("names today's with its time, another day's with its weekday, and one just out", () => {
    expect(chipText(chipNews(moments, et(15, 7, 48)), et(15, 7, 48))).toBe(`${cpi.names.join(" · ")} 08:30 · 42m`);
    expect(chipText(chipNews(moments, et(15, 8, 31)), et(15, 8, 31))).toBe(`${cpi.names.join(" · ")} out now`);
    expect(chipText(chipNews(moments, et(15, 9)), et(15, 9))).toMatch(/ Wed 14:00$/);
    expect(chipText(chipNews(moments, et(17, 9)), et(17, 9))).toBe("None ahead");
  });
});

describe("the callouts", () => {
  it("come 15 minutes before and again 2 minutes before", () => {
    expect(calloutsDue(moments, et(15, 8, 10))).toEqual([]);
    expect(calloutsDue(moments, et(15, 8, 16)).map((d) => d.lead)).toEqual([15]);
    expect(calloutsDue(moments, et(15, 8, 29)).map((d) => d.lead)).toEqual([2]);
    expect(calloutsDue(moments, et(15, 8, 30))).toEqual([]);
  });
});

describe("before placing", () => {
  it("warns within 15 minutes before red news and 2 after, and is quiet otherwise", () => {
    expect(newsWarning(moments, et(15, 8, 10))).toBeNull();
    expect(newsWarning(moments, et(15, 8, 20))).toMatch(/in 10m \(08:30\): red news/);
    expect(newsWarning(moments, et(15, 8, 31))).toMatch(/just out/);
    expect(newsWarning(moments, et(15, 8, 33))).toBeNull();
  });
});

describe("the chart's news lines", () => {
  it("show under 15m by default, on every timeframe or none when chosen", () => {
    expect(newsLinesOn("under15", 300)).toBe(true);
    expect(newsLinesOn("under15", 900)).toBe(false);
    expect(newsLinesOn("all", 86_400)).toBe(true);
    expect(newsLinesOn("off", 60)).toBe(false);
  });
  it("tag each moment with its time, and place the year around the chart's moment", () => {
    expect(newsTag(cpi)).toBe(`${cpi.names.join(" · ")} 08:30`);
    expect(newsInView(moments, et(15, 9)).length).toBe(2);
    // A chart's moment more than four weeks before them leaves them out
    expect(newsInView(moments, et(15, 9) - 40 * 86_400)).toEqual([]);
  });
});

describe("a trade's red news", () => {
  const trade = (fillTime: number, r: number): RunTrade => ({ id: String(fillTime), morning: 0, date: "2026-09-15", side: "long", fillTime, r, pnl: r * 100, contracts: 1, coin: 0.5 });

  it("says how near it was in a line", () => {
    expect(newsNearText({ before: { name: "CPI", minutes: 12 }, day: true })).toBe("CPI 12m before");
    expect(newsNearText({ after: { name: "FOMC", minutes: 130 }, day: true })).toBe("FOMC 2h 10m after");
    expect(newsNearText({ day: true })).toBe("Red news that day, more than 3h off");
    expect(newsNearText({ day: false })).toBe("No red news that day");
  });

  it("cuts a backtest's trades by it, from the calendar", () => {
    expect(tradeNews(trade(et(15, 8, 40), 1), moments)).toBe("Within 15m after red news");
    expect(tradeNews(trade(et(15, 8, 20), 1), moments)).toBe("Red news due within 15m");
    expect(tradeNews(trade(et(17, 10), 1), moments)).toBe("No red news that day");
    expect(tradeNews(trade(et(15, 8, 40), 1), null)).toBe("Not read");
    const rows = tradeCuts([trade(et(15, 8, 40), 1), trade(et(15, 8, 45), -1), trade(et(17, 10), 2)], moments).news;
    expect(rows.map((r) => [r.name, r.trades])).toEqual([
      ["Within 15m after red news", 2],
      ["No red news that day", 1],
    ]);
  });
});
