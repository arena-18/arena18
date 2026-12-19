import { describe, expect, it } from "vitest";
import { timeframeWords } from "@/lib/market/timeframeChoices";
import { parseTimeframe } from "@/lib/market/types";

describe("the comma box's reading", () => {
  it("reads what is typed as the trader says it", () => {
    const read = (text: string) => {
      const tf = parseTimeframe(text);
      return tf && timeframeWords(tf);
    };
    expect(read("4")).toBe("4 minutes");
    expect(read("1")).toBe("1 minute");
    expect(read("4h")).toBe("4 hours");
    expect(read("1h")).toBe("1 hour");
    expect(read("90")).toBe("90 minutes");
    expect(read("1d")).toBe("1 day");
    expect(read("1w")).toBe("1 week");
    expect(read("w")).toBe("1 week");
    expect(read("4x")).toBeNull();
  });
});
