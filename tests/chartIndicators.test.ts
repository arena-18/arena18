import { describe, expect, it } from "vitest";
import { addIndicator, changeIndicator, copyIndicators, indicatorsOf, removeIndicator, resetIndicator, toggleFolded } from "@/lib/indicators/chartIndicators";

describe("each chart's indicators", () => {
  it("adds an indicator with its defaults to one chart only", () => {
    const charts = addIndicator([], 1, "ema");
    expect(charts[0]).toEqual([]);
    expect(charts[1]).toHaveLength(1);
    expect(charts[1][0]).toMatchObject({ definitionId: "ema", visible: true });
    expect(addIndicator([], 0, "no-such")).toEqual([]);
  });

  it("changes, resets and removes one indicator", () => {
    let charts = addIndicator(addIndicator([], 0, "ema"), 0, "vwap");
    const [ema, vwap] = charts[0];
    const period = ema.params.length;
    charts = changeIndicator(charts, 0, ema.instanceId, { visible: false, opacity: 0.5, params: { length: 50 } });
    expect(charts[0][0]).toMatchObject({ visible: false, opacity: 0.5 });
    expect(charts[0][0].params.length).toBe(50);
    expect(charts[0][1]).toBe(vwap);
    charts = resetIndicator(charts, 0, ema.instanceId);
    expect(charts[0][0].params.length).toBe(period);
    expect(charts[0][0].opacity).toBe(1);
    charts = removeIndicator(charts, 0, ema.instanceId);
    expect(charts[0].map((i) => i.definitionId)).toEqual(["vwap"]);
  });

  it("copies a chart's indicators onto others in place of theirs, each with its own id", () => {
    let charts = addIndicator(addIndicator([], 0, "ema"), 2, "vwap");
    charts = changeIndicator(charts, 0, charts[0][0].instanceId, { params: { length: 9 } });
    const copied = copyIndicators(charts, 0, [0, 1, 2]);
    expect(copied[1].map((i) => i.definitionId)).toEqual(["ema"]);
    expect(copied[2].map((i) => i.definitionId)).toEqual(["ema"]);
    expect(copied[2][0].params.length).toBe(9);
    expect(copied[2][0].instanceId).not.toBe(charts[0][0].instanceId);
    expect(copied[0]).toEqual(charts[0]);
  });

  it("leaves out indicators this version does not have, and folds tables by key", () => {
    const charts = { charts: [[{ instanceId: "x", definitionId: "gone", params: {}, visible: true }]], folded: [] };
    expect(indicatorsOf(charts, 0)).toEqual([]);
    expect(indicatorsOf(charts, 3)).toEqual([]);
    expect(toggleFolded(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleFolded(["a", "b"], "a")).toEqual(["b"]);
  });
});
