import { describe, expect, it } from "vitest";
import { givesBack } from "@/components/handBack";

describe("the chart's keys after a click on a control", () => {
  it("come back from a checkbox or a list changed with the pointer", () => {
    expect(givesBack({ tagName: "INPUT", type: "checkbox", inDialog: false }, true)).toBe(true);
    expect(givesBack({ tagName: "SELECT", inDialog: false }, true)).toBe(true);
  });
  it("come back from a button clicked, not one pressed from the keyboard", () => {
    expect(givesBack({ tagName: "BUTTON", inDialog: false }, true)).toBe(true);
    expect(givesBack({ tagName: "BUTTON", inDialog: false }, false)).toBe(false);
  });
  it("stay with one changed from the keyboard, one in a dialog, and any box typed in", () => {
    expect(givesBack({ tagName: "SELECT", inDialog: false }, false)).toBe(false);
    expect(givesBack({ tagName: "INPUT", type: "checkbox", inDialog: true }, true)).toBe(false);
    expect(givesBack({ tagName: "INPUT", type: "text", inDialog: false }, true)).toBe(false);
  });
});
