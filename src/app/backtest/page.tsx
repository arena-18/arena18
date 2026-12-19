import type { Metadata } from "next";
import { BacktestScreen } from "@/components/backtest/BacktestScreen";

export const metadata: Metadata = { title: "Backtest" };

export default function Page() {
  return <BacktestScreen />;
}
