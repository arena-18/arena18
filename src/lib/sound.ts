import type { FillSound } from "./trading/fillSound";

// Short tones for fills, made in the page (no sound files): one soft note in, two rising notes out at a gain, two
// falling ones out at a loss, one lower note out about even. A browser plays sound only after the page has been pressed
// or typed in, which placing an order always is.

/** Each sound as its notes, in hertz */
const NOTES: Record<FillSound, number[]> = { entry: [880], win: [784, 1175], loss: [523, 392], flat: [587] };

const NOTE_S = 0.11;
const GAP_S = 0.035;
const LEVEL = 0.12;

let context: AudioContext | null = null;

export function playFillSound(kind: FillSound): void {
  playNotes(NOTES[kind]);
}

/** An alert going off: three notes up and the first again, apart from any fill's sound */
export function playAlertSound(): void {
  playNotes([660, 880, 1320, 660]);
}

function playNotes(notes: number[]): void {
  if (typeof window === "undefined" || typeof AudioContext === "undefined") return;
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") void context.resume();
    const start = context.currentTime + 0.01;
    notes.forEach((frequency, i) => {
      const at = start + i * (NOTE_S + GAP_S);
      const tone = context!.createOscillator();
      const gain = context!.createGain();
      tone.type = "sine";
      tone.frequency.value = frequency;
      // A quick rise and a soft fall, so the note neither clicks nor rings
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(LEVEL, at + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + NOTE_S);
      tone.connect(gain).connect(context!.destination);
      tone.start(at);
      tone.stop(at + NOTE_S + 0.02);
    });
  } catch {
    // No sound is never a reason for an order to fail
  }
}
