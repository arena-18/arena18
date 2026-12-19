"use client";

import { useState } from "react";
import { anyAffiliate, firmHref, firmsFor, type FirmLink } from "@/lib/affiliate/firmLinks";
import type { Milestone } from "@/lib/backtest/milestone";
import { formatMoney } from "@/lib/journal/stats";
import type { PropPlan } from "@/lib/practice/prop/rules";

// The card a backtest morning ends on when it passed, failed or paid out: what happened, in numbers the trader can
// check against the run, and where to do it for real. A pass and a payout lead with the firms; a failure leads with
// what tripped it, the firms underneath.

const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export function MilestoneCard({ milestone, plan, date, bought, onNext }: { milestone: Milestone; plan: PropPlan; date: string; bought?: string | null; onNext(): void }) {
  const planShort = plan.name.split(/[,→]/)[0].trim();
  const morning = milestone.morning + 1;
  let tag: { text: string; tone: string };
  let headline: string;
  let facts: string;
  let next: string;
  if (milestone.kind === "passed") {
    tag = { text: "Passed", tone: "border-gain text-gain" };
    headline = `Passed the ${planShort} on morning ${morning}`;
    const closest = milestone.closestLosses === null ? "" : ` · at worst ${plural(milestone.closestLosses, "loss", "losses")} above the floor`;
    facts = `${plural(milestone.trades, "trade")} over ${plural(milestone.daysTraded, "day")} · worst day ${formatMoney(milestone.worstDay, true)}${closest}`;
    next = "Keep going funded";
  } else if (milestone.kind === "payout") {
    tag = { text: "Payout", tone: "border-gain text-gain" };
    headline = `${formatMoney(milestone.toTrader)} paid to you`;
    facts = `Payout ${milestone.number} · ${formatMoney(milestone.amount)} taken from the account · ${formatMoney(milestone.paidSoFar)} paid to you in all`;
    next = "Next morning";
  } else {
    tag = { text: "Failed", tone: "border-loss text-loss" };
    headline = `Failed on morning ${morning}: ${milestone.rule === "max loss" ? "max loss" : "daily loss limit"}`;
    const why = milestone.rule === "max loss" ? `the balance went under the floor of ${formatMoney(milestone.floor)}` : "the day hit the firm's daily loss limit";
    facts = `The day ended ${formatMoney(milestone.dayPnl, true)}, and ${why}. This attempt lasted ${plural(milestone.mornings, "morning")}.`;
    next = `Next morning · attempt ${milestone.attempt + 1}`;
  }
  const firms = firmsFor(plan.firm);
  const failed = milestone.kind === "failed";

  return (
    <div className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-line bg-surface p-5 shadow-sm">
      <div className="flex items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider ${tag.tone}`}>{tag.text}</span>
        <span className="text-xs text-muted">
          {plan.firm} · {date}
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        <h2 className="text-xl font-semibold tracking-tight text-balance">{headline}</h2>
        <p className="text-sm text-muted">{facts}</p>
        {/* A growing run: the evaluation this morning's pass or payout bought, or why none was */}
        {bought && <p className="text-sm font-medium">{bought}</p>}
      </div>

      {!failed && <FirmList firms={firms} plan={plan} planShort={planShort} title="Ready to do it for real?" />}

      <button type="button" onClick={onNext} className="rounded-lg bg-accent py-2.5 font-semibold text-accent-text">
        {next}
      </button>

      {failed && <FirmList firms={firms} plan={plan} planShort={planShort} title="Pass it here first, then take the same plan for real" quiet />}
    </div>
  );
}

function FirmList({ firms, plan, planShort, title, quiet = false }: { firms: FirmLink[]; plan: PropPlan; planShort: string; title: string; quiet?: boolean }) {
  const paid = anyAffiliate(firms);
  if (!firms.length) return null;
  return (
    <div className={`flex flex-col gap-2 rounded-lg p-3 ${quiet ? "bg-surface-2" : "border border-text"}`}>
      <h3 className={`font-medium ${quiet ? "text-xs text-muted" : "text-sm"}`}>{title}</h3>
      {firms.map((link) => (
        <FirmRow key={link.firm} link={link} label={link.firm === plan.firm ? `${link.firm} · ${planShort}` : link.firm} />
      ))}
      <p className="text-[11px] text-muted">
        {paid
          ? "These links pay the developer a commission at no cost to you. It's how this app stays free."
          : "Not affiliated with any firm. Check each firm's current rules before you buy."}
      </p>
    </div>
  );
}

function FirmRow({ link, label }: { link: FirmLink; label: string }) {
  const [copied, setCopied] = useState(false);
  const code = link.affiliate?.code;
  const copy = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="min-w-0 flex-1">{label}</span>
      {code && (
        <button type="button" onClick={() => void copy()} className="rounded-md border border-dashed border-line px-2 py-0.5 font-mono text-xs" title={link.affiliate?.perk ?? "Copy the code"}>
          {copied ? "Copied" : code}
        </button>
      )}
      <a href={firmHref(link)} target="_blank" rel="noopener noreferrer sponsored" className="rounded-md border border-line px-2.5 py-1 text-xs font-medium hover:border-text">
        Open {link.firm} ↗
      </a>
      {link.affiliate?.perk && <span className="w-full text-[11px] text-muted">{link.affiliate.perk}</span>}
    </div>
  );
}
