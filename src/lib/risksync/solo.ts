import { createPersistentStore } from "../persistentStore";
import type { RiskGroup } from "./client";

// Trading one account (15 Oct 2026;
// asked for as setting up the position tool, seeing the risk and executing easily). The Risk-Sync card's "One account"
// arms an idea with leg 1 alone on the account picked, so it is run by the same engine as a group trade (the stop and
// target at the broker, moved to the box's exact prices after the fill, the target pinned at 1R of the fill), kept in the
// journal with its structure, recap and share cards, and drawn on the chart as a running trade. The group is left as
// it is; the account and its risk are kept here, live and paper apart.

export interface SoloChoice {
  /** The account's key */
  account: string | null;
  /** Dollars at risk; the account's own risk in the group, else the group's, when null */
  risk: number | null;
}

export interface SoloState {
  on: boolean;
  live: SoloChoice;
  paper: SoloChoice;
}

export const soloStore = createPersistentStore<SoloState>("sinktrades.risksync.solo.v1", {
  on: false,
  live: { account: null, risk: null },
  paper: { account: null, risk: null },
});

/** The group as one account trades it: leg 1 that account alone, legs 2 and 3 left out */
export function soloGroup(group: RiskGroup, account: string, risk: number): RiskGroup {
  const empty = { primary: "", followers: [] as string[] };
  return {
    ...group,
    slots: [{ primary: account, followers: [] }, empty, empty],
    riskPerAccount: risk,
    // One leg: how legs are sized and stopped does not apply
    style: "building",
    // The group's minis switch is not shown here: one account trades the chart's market
    minis: false,
    accounts: { ...group.accounts, [account]: { ...group.accounts[account], risk } },
  };
}

/** What a full loss at this risk (and the buffer the sizing rounds up into) leaves an account */
export interface LossLeaves {
  /** Above the floor after it; null when the floor is not known */
  room: number | null;
  /** Such losses it could take from now before the floor */
  losses: number | null;
  /** Of today's loss limit after it; null without one */
  dayLeft: number | null;
  /** A loss would reach the floor or the day's limit */
  breaks: boolean;
  /** One loss of room left after it, or under */
  tight: boolean;
}

export function lossLeaves(standing: { room: number | null; dayLeft: number | null }, risk: number, buffer: number): LossLeaves {
  const loss = risk + Math.max(0, buffer);
  const room = standing.room === null ? null : standing.room - loss;
  const losses = standing.room === null || loss <= 0 ? null : Math.floor(standing.room / loss);
  const dayLeft = standing.dayLeft === null ? null : standing.dayLeft - loss;
  const breaks = (room !== null && room <= 0) || (dayLeft !== null && dayLeft < 0);
  return { room, losses, dayLeft, breaks, tight: !breaks && losses !== null && losses <= 2 };
}
