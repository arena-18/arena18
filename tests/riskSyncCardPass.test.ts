// @vitest-environment node
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RunningIdea } from "@/components/trade/RiskSyncCard";
import { getSymbol } from "@/lib/market/symbols";
import { propPlan } from "@/lib/practice/prop/firms";
import { passReads } from "@/lib/risksync/passLine";
import { SetupEditor } from "@/components/accounts/AccountsScreen";
import { accountHealth } from "@/lib/trading/health";
import type { AccountRow } from "@/lib/accounts/accounts";
import type { Idea, IdeaLeg } from "@/lib/risksync/types";

// The Risk-Sync card's running trade with each account's pass line (8 Dec 2026): the price, what is still to make, and
// Close for an account that can leave the trade without ending it. Rendered to markup, as the test copy cannot arm a
// paper idea (paper fills need ProjectX prices).

const MNQ = getSymbol("MNQ");
const topstep = propPlan("topstep-50k-standard")!;
const passAt = topstep.evaluation!.start + topstep.evaluation!.target!;
const evaluation = { plan: "topstep-50k-standard", stage: "evaluation" as const, floor: null };

const leg = (slot: number, account: string, name: string, status: IdeaLeg["status"], fillPrice: number | null): IdeaLeg => ({
  id: `${account}-${slot}`,
  slot,
  account,
  accountName: name,
  role: "primary",
  entry: 23_600,
  contracts: 2,
  status,
  orderId: null,
  placedAt: null,
  fillPrice,
  error: null,
});

const idea = {
  id: "i1",
  symbol: "MNQ",
  side: "long",
  stop: 23_550,
  target: 23_700,
  riskPerAccount: 200,
  buffer: 0,
  slots: [],
  limits: { accounts: {}, maxContracts: null },
  leaderType: "market",
  createdAt: 0,
  status: "active",
  legs: [leg(1, "paper:1", "Paper 1", "filled", 23_600), leg(1, "paper:2", "Paper 2", "filled", 23_600), leg(2, "paper:3", "Paper 3", "resting", null)],
  events: [],
  warnings: [],
  paper: true,
} as unknown as Idea;

describe("the running trade's pass lines on the card", () => {
  const balances: Record<string, number> = { "paper:1": passAt - 100, "paper:2": passAt + 40, "paper:3": passAt - 1_000 };
  const passes = passReads(idea, MNQ, (key) => ({ balance: balances[key], setup: evaluation }), 25);
  const html = renderToStaticMarkup(
    createElement(RunningIdea, {
      idea,
      info: MNQ,
      price: 23_620,
      nameOf: (key: string) => key,
      passes,
      buffer: 25,
      onBuffer: () => undefined,
      onFlatten: () => undefined,
      onCancel: () => undefined,
      onCloseAccount: () => undefined,
      onAutoPass: () => undefined,
    }),
  );

  it("names each account's pass price and what it still has to make, or that it is at its mark", () => {
    const near = passes.find((p) => p.account === "paper:1")!;
    expect(html).toContain(`Pass ${near.price!.toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
    expect(html).toContain("Paper 1");
    expect(html).toContain("to go");
    expect(html).toContain("Paper 2 · at its pass mark");
    // A resting leg has nothing open yet: only the distance
    expect(html).toContain("Paper 3 · ");
    expect(html).toContain("to pass");
  });

  it("offers Close and the at-mark switch on the accounts holding something while others are in, and the buffer to type", () => {
    expect(html.match(/>Close</g)?.length).toBe(3);
    expect(html.match(/type="checkbox"/g)?.length).toBe(3);
    expect(html).toContain("at mark");
    expect(html).toContain("Buffer past the mark");
    expect(html).toContain('value="25"');
  });
});

// 15 Dec 2026: LucidFlex evaluations, where a 40% consistency rule puts the pass above the target
describe("the pass rows under a consistency rule", () => {
  const flex = (passAt?: number) => ({ plan: "lucid-50k-flex-dll", stage: "evaluation" as const, floor: null, ...(passAt ? { passAt } : {}) });
  const setups: Record<string, ReturnType<typeof flex>> = { "paper:1": flex(54_558), "paper:2": flex(54_578), "paper:3": flex() };
  const balances: Record<string, number> = { "paper:1": 54_044, "paper:2": 50_993, "paper:3": 52_000 };
  const two = { ...idea, legs: [leg(1, "paper:1", "Lucid 0005", "filled", 23_600), leg(1, "paper:2", "Lucid 0006", "filled", 23_600), leg(1, "paper:3", "Lucid 0007", "filled", 23_600)] } as unknown as Idea;
  const passes = passReads(two, MNQ, (key) => ({ balance: balances[key], setup: setups[key], today: 0 }), 25);
  const html = renderToStaticMarkup(
    createElement(RunningIdea, {
      idea: two,
      info: MNQ,
      price: 23_620,
      nameOf: (key: string) => key,
      passes,
      buffer: 25,
      onBuffer: () => undefined,
      onFlatten: () => undefined,
      onCancel: () => undefined,
      onCloseAccount: () => undefined,
      onAutoPass: () => undefined,
    }),
  );

  it("gives the typed mark a price, says when the rule holds a pass back today, and flags a mark nobody checked", () => {
    expect(html).toContain("Lucid 0005");
    expect(html).not.toContain("Lucid 0005 · at its pass mark");
    expect(html).toContain("Lucid 0006 · cannot pass today · 40% rule");
    expect(html).toContain("consistency not checked");
    expect(html).toContain("The mark is the balance you typed from the firm&#x27;s dashboard, $54,558.");
    // The held account has no at-mark switch, only Close
    expect(html.match(/type="checkbox"/g)?.length).toBe(2);
    expect(html.match(/>Close</g)?.length).toBe(3);
  });

  it("asks for the firm's pass balance on the Accounts page, for a real evaluation", () => {
    const account = { key: "tradovate:5", venue: "tradovate" as const, name: "LFE0500000000001", platform: "Tradovate", balance: 54_044, canTrade: true };
    const setup = flex(54_558);
    const row = { account, setup, guessed: false, markets: [], error: null, state: "flat", chip: "Flat", health: accountHealth({ account, setup, trades: [], perLoss: 250, now: Date.UTC(2026, 11, 15, 15) }) } as unknown as AccountRow;
    const editor = renderToStaticMarkup(createElement(SetupEditor, { row, perLoss: 250 }));
    expect(editor).toContain("Passes at, as the firm shows");
    expect(editor).toContain('value="54558"');
    expect(editor).toContain("within 40% of its profit");
    expect(editor).toContain("Consistency");
    expect(editor).toContain("$514");
  });
});
