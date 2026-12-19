// Risk cut on a funded account near its floor until it has room again (25 Oct 2026, after the question of whether to; on the
// trades of one long prop run played six months ahead with the 8-loss payout cushion, half risk while a funded account
// had under 4 full losses of room paid the same, $15,949 against $15,959 on L1, and hit the floor less: L2 3% to 1%, L3 17%
// to 8%, and at half the edge L2 16% to 6%, L3 41% to 26%; it braked on 0-8% of days. Half under 6 and a quarter under 3
// held every leg to 0-5% at half the edge for about 5% of the payouts. Without the payout cushion it braked on half the
// days or more and cost 10-40% of the payouts.) Room is counted in full losses at the account's full risk and the buffer.

export interface BrakeStep {
  /** Under this many full losses of room... */
  under: number;
  /** ...the account trades at this share of its risk */
  scale: number;
}

export type RoomBrakeId = "off" | "half4" | "firm";

export const ROOM_BRAKES: { id: RoomBrakeId; name: string; steps: readonly BrakeStep[] }[] = [
  { id: "off", name: "Off", steps: [] },
  { id: "half4", name: "Half under 4", steps: [{ under: 4, scale: 0.5 }] },
  {
    id: "firm",
    name: "Half under 6, ¼ under 3",
    steps: [
      { under: 3, scale: 0.25 },
      { under: 6, scale: 0.5 },
    ],
  },
];

/** What the trader's data picked (above) */
export const RECOMMENDED_BRAKE: RoomBrakeId = "half4";

export const brakeSteps = (id: RoomBrakeId | undefined): readonly BrakeStep[] => ROOM_BRAKES.find((b) => b.id === id)?.steps ?? [];

/** The share of its risk an account trades at with this much room, in full losses: the tightest step it is under */
export function brakeScale(steps: readonly BrakeStep[], losses: number): number {
  let scale = 1;
  for (const step of steps) if (losses < step.under) scale = Math.min(scale, step.scale);
  return scale;
}

/** What the Risk-Sync card suggests for a live account: cut its risk, it is already braked, or back to its full risk */
export interface LiveBrake {
  kind: "cut" | "held" | "back";
  /** Room in full losses at its full risk and the buffer */
  losses: number;
  /** Its full risk: what it was before a cut taken here, else the larger of its own and the group's */
  full: number;
  /** The risk suggested (for "held", its risk now) */
  risk: number;
  /** The step it is under, for the line: "half under 4" */
  under: number | null;
}

const toTens = (n: number) => Math.max(10, Math.round(n / 10) * 10);

/**
 * A live account's suggestion, or null with nothing to say: only a funded account with a known room. Cut when its risk is
 * over the braked one, held when it is already at or under it (an account lowered by hand counts), back to its full risk
 * once it has room again, only after a cut made here (`brakedFrom`), so a risk lowered for other reasons is left alone.
 */
export function liveBrake(input: {
  funded: boolean;
  room: number | null;
  /** Its risk now: its own, else the group's */
  risk: number;
  groupRisk: number;
  buffer: number;
  /** Its risk before a cut taken from this suggestion, kept until it goes back */
  brakedFrom: number | null;
  steps?: readonly BrakeStep[];
}): LiveBrake | null {
  const { funded, room, risk, groupRisk, buffer, brakedFrom } = input;
  const steps = input.steps ?? brakeSteps(RECOMMENDED_BRAKE);
  if (!funded || room === null || !steps.length) return null;
  const full = brakedFrom ?? Math.max(risk, groupRisk);
  const losses = Math.max(0, room) / Math.max(1, full + buffer);
  const scale = brakeScale(steps, losses);
  if (scale < 1) {
    const braked = toTens(full * scale);
    const under = steps.filter((s) => losses < s.under).reduce((a, s) => Math.min(a, s.under), Infinity);
    return risk > braked ? { kind: "cut", losses, full, risk: braked, under } : { kind: "held", losses, full, risk, under };
  }
  return brakedFrom !== null && risk < full ? { kind: "back", losses, full, risk: full, under: null } : null;
}
