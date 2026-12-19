import { describe, expect, it } from "vitest";
import { dayNews, mergeNews, nearNews, newsMoments, newsNear, nextNews, parseFfWeek, parseNewfac, shortName, weekSpan } from "@/lib/news/news";

// US red folder news from Forex Factory's calendar (brought over from the private app this edition came from, 5 Dec 2026, less its parts
// for screens this edition does not have)

const csv = [
  "﻿date,time,currency,impact,event,actual,forecast,previous",
  // A summer jobs report: 12:30 UTC is 08:30 in New York
  "Fri Jun 6 2025,12:30,USD,High,Non-Farm Employment Change,139K,126K,147K",
  "Fri Jun 6 2025,12:30,USD,High,Unemployment Rate,4.2%,4.2%,4.2%",
  "Fri Jun 6 2025,12:30,EUR,High,Something Else,,,",
  "Fri Jun 6 2025,14:00,USD,Low,Wholesale Inventories m/m,,,",
  "Fri Jun 6 2025,All Day,USD,,Bank Holiday,,,",
  'Wed Jun 11 2025,12:30,USD,High,CPI m/m,0.1%,0.2%,"0.2%"',
  "Wed Jun 18 2025,18:00,USD,High,FOMC Statement,,,",
  "Wed Jun 18 2025,18:30,USD,High,FOMC Press Conference,,,",
  "Thu Jun 19 2025,12:30,USD,Medium,Unemployment Claims,,,",
].join("\n");

describe("the calendar's history", () => {
  const events = parseNewfac(csv);
  it("keeps USD events of high and medium impact with a time, in UTC", () => {
    expect(events.map((e) => e.title)).toEqual(["Non-Farm Employment Change", "Unemployment Rate", "CPI m/m", "FOMC Statement", "FOMC Press Conference", "Unemployment Claims"]);
    expect(events[0]).toMatchObject({ at: Date.UTC(2025, 5, 6, 12, 30) / 1000, impact: "high", actual: "139K", forecast: "126K", previous: "147K" });
    expect(events.at(-1)?.impact).toBe("medium");
  });

  it("groups a minute's events under short names, red ones only unless asked", () => {
    const moments = newsMoments(events);
    expect(moments.map((m) => m.names.join(" · "))).toEqual(["NFP", "CPI", "FOMC", "FOMC presser"]);
    expect(newsMoments(events, true)).toHaveLength(5);
    expect(shortName("Core PCE Price Index m/m")).toBe("PCE");
    expect(shortName("President Trump Speaks")).toBe("Trump");
    expect(shortName("Wholesale Inventories m/m")).toBe("Wholesale Inventories");
  });

  it("finds the next red news, counting one just out as now", () => {
    const moments = newsMoments(events);
    const cpi = Date.UTC(2025, 5, 11, 12, 30) / 1000;
    expect(nextNews(moments, cpi - 600)?.names).toEqual(["CPI"]);
    expect(nextNews(moments, cpi + 60)?.names).toEqual(["CPI"]);
    expect(nextNews(moments, cpi + 300)?.names).toEqual(["FOMC"]);
  });

  it("says how near a trade was to red news, and whether its day had any", () => {
    const moments = newsMoments(events);
    const cpi = Date.UTC(2025, 5, 11, 12, 30) / 1000;
    const dayStart = Date.UTC(2025, 5, 10, 22) / 1000;
    const near = newsNear(moments, cpi + 12 * 60, dayStart);
    expect(near).toEqual({ before: { name: "CPI", minutes: 12 }, day: true });
    expect(nearNews(near, 15)).toBe(true);
    expect(nearNews(near, 10)).toBe(false);
    const quiet = newsNear(moments, Date.UTC(2025, 5, 12, 14) / 1000, Date.UTC(2025, 5, 11, 22) / 1000);
    expect(quiet).toEqual({ day: false });
  });
});

describe("this week's export", () => {
  const feed = [
    { title: "ISM Services PMI", country: "USD", date: "2026-10-05T10:00:00-04:00", impact: "Medium", forecast: "51.7", previous: "52.0" },
    { title: "FOMC Meeting Minutes", country: "USD", date: "2026-10-07T14:00:00-04:00", impact: "High", forecast: "", previous: "" },
    { title: "Bank Holiday", country: "AUD", date: "2026-10-04T16:00:00-04:00", impact: "Holiday" },
  ];
  it("reads its USD events with New York's offset, and replaces the history's week with it", () => {
    const week = parseFfWeek(feed);
    expect(week).toEqual([
      { at: Date.UTC(2026, 9, 5, 14) / 1000, title: "ISM Services PMI", impact: "medium", forecast: "51.7", previous: "52.0" },
      { at: Date.UTC(2026, 9, 7, 18) / 1000, title: "FOMC Meeting Minutes", impact: "high" },
    ]);
    const span = weekSpan(week)!;
    expect(new Date(span.from * 1000).toISOString()).toBe("2026-10-03T00:00:00.000Z");
    expect(new Date(span.to * 1000).toISOString()).toBe("2026-10-11T00:00:00.000Z");
    const history = [
      { at: Date.UTC(2026, 9, 7, 18) / 1000, title: "FOMC Meeting Minutes", impact: "high" as const },
      { at: Date.UTC(2026, 9, 2, 12, 30) / 1000, title: "Non-Farm Employment Change", impact: "high" as const },
    ];
    expect(mergeNews(history, week, span).map((e) => e.title)).toEqual(["Non-Farm Employment Change", "ISM Services PMI", "FOMC Meeting Minutes"]);
    expect(parseFfWeek("<html>Request Denied</html>")).toEqual([]);
  });
});

describe("backtested trades' red news", () => {
  it("puts each trade in the first row that fits", async () => {
    const { newsRow } = await import("@/lib/practice/newsRows");
    expect(newsRow({ before: { name: "CPI", minutes: 10 }, after: { name: "FOMC", minutes: 5 }, day: true })).toBe("Within 15m after red news");
    expect(newsRow({ after: { name: "FOMC", minutes: 5 }, day: true })).toBe("Red news due within 15m");
    expect(newsRow({ before: { name: "CPI", minutes: 40 }, day: true })).toBe("Within an hour of red news");
    expect(newsRow({ before: { name: "CPI", minutes: 90 }, day: true })).toBe("Red news that day, further off");
    expect(newsRow({ day: false })).toBe("No red news that day");
    expect(newsRow(undefined)).toBe("Not read");
  });
});

describe("practising news days", () => {
  it("finds the trade dates with FOMC minutes, decisions, or any red news", async () => {
    const { newsDayDates, newsMoments, tradeDateOf } = await import("@/lib/news/news");
    const at = (iso: string) => Date.parse(iso) / 1000;
    const events = [
      { at: at("2026-10-07T18:00:00Z"), title: "FOMC Meeting Minutes", impact: "high" as const },
      { at: at("2026-09-16T18:00:00Z"), title: "FOMC Statement", impact: "high" as const },
      { at: at("2026-09-16T18:00:00Z"), title: "Federal Funds Rate", impact: "high" as const },
      { at: at("2026-10-14T12:30:00Z"), title: "CPI m/m", impact: "high" as const },
      { at: at("2026-10-15T12:30:00Z"), title: "Unemployment Claims", impact: "medium" as const },
    ];
    const moments = newsMoments(events, true);
    expect([...newsDayDates(moments, "fomc-minutes")]).toEqual(["2026-10-07"]);
    expect([...newsDayDates(moments, "fomc-decision")]).toEqual(["2026-09-16"]);
    expect([...newsDayDates(moments, "fomc")].sort()).toEqual(["2026-09-16", "2026-10-07"]);
    expect([...newsDayDates(moments, "red")].sort()).toEqual(["2026-09-16", "2026-10-07", "2026-10-14"]);
    // From the 18:00 open it is the next trade date
    expect(tradeDateOf(at("2026-10-06T22:30:00Z"))).toBe("2026-10-07");
    expect(tradeDateOf(at("2026-10-06T21:30:00Z"))).toBe("2026-10-06");
  });
});

describe("a morning's red news", () => {
  it("lists a trade date's red moments in time order, an evening one going to the next date", () => {
    // EST: 08:30 CPI and 14:00 FOMC on Wed 13 Dec 2023; a 20:00 speech that evening belongs to Thursday
    const et = (h: number, m = 0) => Date.UTC(2023, 11, 13, h + 5, m) / 1000;
    const moments = newsMoments([
      { at: et(14), title: "Federal Funds Rate", impact: "high" },
      { at: et(8, 30), title: "CPI m/m", impact: "high" },
      { at: et(10), title: "Crude Oil Inventories", impact: "medium" },
      { at: et(20), title: "Fed Chair Powell Speaks", impact: "high" },
    ]);
    expect(dayNews(moments, "2023-12-13").map((m) => m.at)).toEqual([et(8, 30), et(14)]);
    expect(dayNews(moments, "2023-12-14").map((m) => m.at)).toEqual([et(20)]);
  });
});
