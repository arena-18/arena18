"use client";

import type { MutableRefObject } from "react";
import type { PositionBox } from "@/components/chart/positionBox";
import type { TradeChart } from "@/components/chart/tradeChart";
import { usePracticeDesk } from "@/components/replay/practiceDesk";
import type { PriceChoice } from "./PriceMenu";
import type { SymbolInfo } from "@/lib/market/symbols";
import type { Bar, Timeframe } from "@/lib/market/types";
import { tradeReplay, useTradeReplay } from "./tradeReplay";

// Trading during the Trade page's rewind: the box, its order and the trade bar as on the live page (practiceDesk.tsx),
// but every trade a practice one played out on the replay's minutes, sent nowhere and kept nowhere. Shown in place of
// the order card.

/** What the page routes to the replay's trades while it shows: the chart's lines, Long and Short, the price menu */
export interface ReplayLineActions {
  move(key: string, price: number): void;
  close(key: string): void;
  drop(side: "long" | "short"): void;
  choices(price: number): PriceChoice[];
  pick(choice: PriceChoice, price: number): void;
  /** What a line says while it is dragged */
  title(key: string, price: number): string;
  /** The box dragged on the chart */
  setBox(box: PositionBox | null): void;
}

interface Props {
  info: SymbolInfo;
  chart: TradeChart | null;
  /** The page's risk a trade and the R a box's target starts at */
  risk: number;
  /** Dollars past the risk a trade may take, as the live order card sizes */
  buffer: number;
  targetR: number;
  timeframe: Timeframe;
  /** The market's 1-minute bars, which the replay is built from */
  minutes: Bar[] | null;
  /** The latest the replay reaches, where a trade still on stops being played */
  latest: number;
  oneClick: boolean;
  sound: boolean;
  lines: MutableRefObject<ReplayLineActions | null>;
  /** Where the order strip goes, under the charts */
  barSlot: (node: React.ReactNode) => React.ReactNode;
}

export function ReplayDesk({ info, chart, risk, buffer, targetR, timeframe, minutes, latest, oneClick, sound, lines, barSlot }: Props) {
  const replay = useTradeReplay();
  const desk = usePracticeDesk({
    info,
    chart,
    orders: replay.orders,
    setOrders: tradeReplay.setOrders,
    at: replay.at ?? 0,
    minutes,
    end: latest,
    risk,
    buffer,
    targetR,
    planName: "Replay",
    timeframe,
    oneClick,
    sound,
  });
  lines.current = { move: desk.move, close: desk.close, drop: desk.drop, choices: desk.choices, pick: desk.pick, setBox: desk.setBox, title: desk.title };

  return (
    <>
      {barSlot(desk.bar)}
      <div className="flex flex-col gap-4 p-3 text-[13px]">
        <div>
          <p className="font-semibold">Replay · practice</p>
          <p className="text-xs text-muted">Trades here play out on the replay. Nothing is sent or kept; they go when the replay ends.</p>
        </div>
        {desk.panel({ title: "Practice trades" })}
        {replay.note && <p className="rounded-md bg-surface-2 px-2 py-1.5 text-xs text-muted">{replay.note}</p>}
      </div>
    </>
  );
}
