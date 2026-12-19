import { describe, expect, it } from "vitest";
import {
  addTyped,
  DEFAULT_FAVOURITES,
  favouritesOf,
  kindOf,
  pickerGroups,
  removeCustom,
  toggleFavourite,
  toolbarOf,
  type TimeframeChoices,
} from "@/lib/market/timeframeChoices";

// The trader's timeframes: favourites on the bar, their own typed lengths in the picker

const start: TimeframeChoices = { favourites: DEFAULT_FAVOURITES, custom: [] };

describe("favourites", () => {
  it("are kept shortest first, and fall back to the defaults when none are kept or none read", () => {
    expect(favouritesOf({})).toEqual(DEFAULT_FAVOURITES);
    expect(favouritesOf({ favourites: [] })).toEqual(DEFAULT_FAVOURITES);
    expect(favouritesOf({ favourites: ["4h", "1m", "4h", "120m" as never, "junk" as never] })).toEqual(["1m", "4h"]);
  });

  it("are starred in order and unstarred, the last one kept", () => {
    const added = toggleFavourite(start, "90m");
    expect(added.favourites).toEqual(["1m", "3m", "5m", "15m", "1h", "90m", "4h", "1D"]);
    expect(toggleFavourite(added, "90m").favourites).toEqual(DEFAULT_FAVOURITES);
    const one: TimeframeChoices = { favourites: ["5m"], custom: [] };
    expect(toggleFavourite(one, "5m")).toBe(one);
  });
});

describe("a typed timeframe", () => {
  it("is read as the app writes timeframes, and kept only when it is not a standard one", () => {
    expect(addTyped(start, "15")).toEqual({ choices: start, timeframe: "15m" });
    expect(addTyped(start, "120")?.timeframe).toBe("2h");
    expect(addTyped(start, "1d")?.timeframe).toBe("1D");
    const own = addTyped(start, "7m");
    expect(own?.timeframe).toBe("7m");
    expect(own?.choices.custom).toEqual(["7m"]);
    expect(addTyped(own!.choices, "7")?.choices.custom).toEqual(["7m"]);
  });

  it("is refused when it reads as no timeframe", () => {
    expect(addTyped(start, "2d")).toBeNull();
    expect(addTyped(start, "abc")).toBeNull();
    expect(addTyped(start, "0")).toBeNull();
  });

  it("goes off the bar when removed", () => {
    const own = toggleFavourite(addTyped(start, "7m")!.choices, "7m");
    const gone = removeCustom(own, "7m");
    expect(gone.custom).toEqual([]);
    expect(gone.favourites).toEqual(DEFAULT_FAVOURITES);
  });
});

describe("the picker and the bar", () => {
  it("list every standard timeframe and the trader's own, by kind", () => {
    const groups = pickerGroups({ favourites: DEFAULT_FAVOURITES, custom: ["7m", "5h"] });
    expect(groups.map((g) => g.kind)).toEqual(["minutes", "hours", "days"]);
    expect(groups[0].timeframes.find((t) => t.timeframe === "7m")).toEqual({ timeframe: "7m", own: true });
    expect(groups[0].timeframes.find((t) => t.timeframe === "5m")?.own).toBe(false);
    expect(groups[1].timeframes.map((t) => t.timeframe)).toContain("5h");
    expect(groups[2].timeframes.map((t) => t.timeframe)).toEqual(["1D", "1W"]);
    expect([kindOf("90m"), kindOf("1h"), kindOf("1W")]).toEqual(["hours", "hours", "days"]);
  });

  it("shows the timeframe on screen beside the favourites when it is not one, marked", () => {
    expect(toolbarOf(start, "5m").every((c) => c.favourite)).toBe(true);
    const shown = toolbarOf(start, "90m");
    expect(shown.map((c) => c.timeframe)).toEqual(["1m", "3m", "5m", "15m", "1h", "90m", "4h", "1D"]);
    expect(shown.find((c) => c.timeframe === "90m")?.favourite).toBe(false);
  });
});
