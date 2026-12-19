import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStore, replaceValues, saveBackup, savedSince, validValues, writeValues } from "@/server/appStore";
import { listScreenshots, readScreenshot, removeScreenshot, saveScreenshot } from "@/server/screenshotFiles";

// A data folder of its own for each test, never the app's real one
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sinktrades-store-"));
  process.env.SINKTRADES_DATA_DIR = dir;
});
afterEach(() => {
  delete process.env.SINKTRADES_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("settings and the journal kept on the computer", () => {
  it("saves values by key, and refuses one another window saved since this one read it", () => {
    const first = writeValues({ "sinktrades.chart.v1": '{"symbol":"MES"}' }, {}, 1000);
    expect(first.savedAt["sinktrades.chart.v1"]).toBe(1000);
    // Read at 1000, then another window saves at 2000
    writeValues({ "sinktrades.chart.v1": '{"symbol":"MNQ"}' }, { "sinktrades.chart.v1": 1000 }, 2000);
    const stale = writeValues({ "sinktrades.chart.v1": '{"symbol":"YM"}' }, { "sinktrades.chart.v1": 1000 }, 3000);
    expect(stale.conflicts["sinktrades.chart.v1"]).toEqual({ value: '{"symbol":"MNQ"}', savedAt: 2000 });
    expect(readStore().values["sinktrades.chart.v1"]).toBe('{"symbol":"MNQ"}');
    writeValues({ "sinktrades.chart.v1": null });
    expect(readStore().values).toEqual({});
  });

  it("answers only what was saved at or after a moment, for a page catching up", () => {
    writeValues({ "sinktrades.chart.v1": "a" }, {}, 1000);
    writeValues({ "sinktrades.layouts.v1": "b" }, {}, 2000);
    expect(savedSince(2000)).toEqual({ values: { "sinktrades.layouts.v1": "b" }, savedAt: { "sinktrades.layouts.v1": 2000 } });
    expect(Object.keys(savedSince(1).values)).toEqual(["sinktrades.chart.v1", "sinktrades.layouts.v1"]);
    expect(savedSince(2001).values).toEqual({});
  });

  it("takes only the app's own keys, as text", () => {
    expect(validValues({ "sinktrades.x": "1", "sinktrades.y": null })).toEqual({ "sinktrades.x": "1", "sinktrades.y": null });
    expect(validValues({ other: "1" })).toBeNull();
    expect(validValues({ "sinktrades.x": 1 })).toBeNull();
  });

  it("keeps what was saved in a backup before a restore replaces it", () => {
    writeValues({ "sinktrades.chart.v1": "old" });
    replaceValues({ "sinktrades.journal.v1": "[]" });
    expect(readStore().values).toEqual({ "sinktrades.journal.v1": "[]" });
    const backups = fs.readdirSync(path.join(dir, "backups"));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "backups", backups[0]), "utf8"))).toMatchObject({ label: "before-restore", values: { "sinktrades.chart.v1": "old" } });
    expect(saveBackup("browser localhost:3000", { "sinktrades.a": "1" }, 0)).toMatch(/browser-localhost-3000\.json$/);
  });
});

describe("chart pictures kept as files", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";

  it("saves, lists, reads, replaces and removes a trade's picture", () => {
    expect(saveScreenshot("import-jr_1:x", png)).toBeNull();
    expect(listScreenshots()).toEqual(["import-jr_1:x"]);
    expect(readScreenshot("import-jr_1:x")?.type).toBe("image/png");
    expect(saveScreenshot("import-jr_1:x", "data:image/jpeg;base64,/9j/")).toBeNull();
    expect(readScreenshot("import-jr_1:x")?.type).toBe("image/jpeg");
    expect(fs.readdirSync(path.join(dir, "screenshots"))).toHaveLength(1);
    removeScreenshot("import-jr_1:x");
    expect(listScreenshots()).toEqual([]);
  });

  it("refuses what is not a picture", () => {
    expect(saveScreenshot("t", "data:text/html;base64,PGgxPg==")).toBe("Not a picture.");
    expect(saveScreenshot("", png)).toBe("No trade to keep it with.");
  });
});
