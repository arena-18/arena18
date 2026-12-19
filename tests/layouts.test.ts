import { describe, expect, it } from "vitest";
import {
  addLayout,
  blankSnapshot,
  chartsOf,
  deleteLayout,
  keepInto,
  moveLayout,
  nextName,
  openLayout,
  renameLayout,
  type LayoutBook,
  type LayoutSnapshot,
} from "@/lib/market/layouts";

const htf = { on: true, tfs: ["15m", "4h"] as LayoutSnapshot["htf"]["tfs"] };
const snap = (symbol: string): LayoutSnapshot => blankSnapshot({ symbol, timeframe: "5m" }, htf);
const empty: LayoutBook = { layouts: [], open: null };

describe("layouts", () => {
  it("adds a layout under the next free name and opens it", () => {
    const one = addLayout(empty, snap("MNQ"));
    expect(one.layouts.map((l) => l.name)).toEqual(["Layout 1"]);
    expect(one.open).toBe(one.layouts[0].id);
    const two = addLayout(one, snap("MES"), "  Triad  ");
    expect(two.layouts[1].name).toBe("Triad");
    expect(openLayout(two)?.panes[0].symbol).toBe("MES");
    expect(nextName(renameLayout(two, two.layouts[0].id, "Layout 3"))).toBe("Layout 4");
  });

  it("keeps what is on screen in the open layout only, and leaves the book alone when nothing changed", () => {
    const book = addLayout(addLayout(empty, snap("MNQ")), snap("MES"));
    const kept = keepInto(book, { ...snap("MYM"), link: "timeframe" });
    expect(kept.layouts[0].panes[0].symbol).toBe("MNQ");
    expect(kept.layouts[1]).toMatchObject({ link: "timeframe", panes: [{ symbol: "MYM", timeframe: "5m" }] });
    expect(kept.layouts[1].name).toBe("Layout 2");
    expect(keepInto(kept, { ...snap("MYM"), link: "timeframe" })).toBe(kept);
    expect(keepInto(empty, snap("MNQ"))).toBe(empty);
  });

  it("renames, keeping the old name for an empty one", () => {
    const book = addLayout(empty, snap("MNQ"));
    const id = book.layouts[0].id;
    expect(renameLayout(book, id, "Indices").layouts[0].name).toBe("Indices");
    expect(renameLayout(book, id, "   ").layouts[0].name).toBe("Layout 1");
  });

  it("never deletes the last layout, and opens the one beside the open one deleted", () => {
    let book = addLayout(empty, snap("MNQ"));
    expect(deleteLayout(book, book.layouts[0].id)).toBe(book);
    book = addLayout(addLayout(book, snap("MES")), snap("MYM"));
    const [a, b, c] = book.layouts;
    const opened = { ...book, open: b.id };
    expect(deleteLayout(opened, b.id)).toMatchObject({ open: c.id, layouts: [a, c] });
    expect(deleteLayout({ ...book, open: c.id }, c.id).open).toBe(b.id);
    expect(deleteLayout(opened, a.id).open).toBe(b.id);
  });

  it("moves a layout to a new place", () => {
    const book = addLayout(addLayout(addLayout(empty, snap("MNQ")), snap("MES")), snap("MYM"));
    expect(moveLayout(book, book.layouts[2].id, 0).layouts.map((l) => l.panes[0].symbol)).toEqual(["MYM", "MNQ", "MES"]);
  });

  it("hands its charts to another screen (a backtest run): a copy, the one worked on among them", () => {
    const triad: LayoutSnapshot = {
      ...snap("MNQ"),
      panes: [
        { symbol: "MNQ", timeframe: "5m" },
        { symbol: "MES", timeframe: "5m" },
        { symbol: "MYM", timeframe: "15m" },
      ],
      layout: "3",
      active: 2,
      link: "timeframe",
    };
    const charts = chartsOf(triad);
    expect(charts).toEqual({ panes: triad.panes, layout: "3", active: 2, link: "timeframe" });
    // A copy: changing the run's charts never changes the layout's
    charts.panes[0].symbol = "NQ";
    expect(triad.panes[0].symbol).toBe("MNQ");
    // A worked-on chart past its charts is held to the last
    expect(chartsOf({ ...triad, active: 7 }).active).toBe(2);
  });
});
