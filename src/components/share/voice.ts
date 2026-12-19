"use client";

import { createPersistentStore } from "@/lib/persistentStore";
import { TRADE_HEADER } from "@/lib/trading/live";

// A voice take over a trade's replay (8 Dec 2026, a user asked to explain the trade in their own voice, the video paced
// by what they say). The take is recorded while the replay plays: each press moves the film on, and those presses are
// kept with it as its cuts, so the replay and the video follow the voice. The sound is a file on this computer
// (/api/voice); what is kept here is its length and its cuts.

export interface VoiceTake {
  /** The file's id: the trade's id and when it was recorded */
  id: string;
  seconds: number;
  /** When each press came, in seconds from the take's start */
  cuts: number[];
  /** What the browser recorded: "audio/webm", "audio/mp4" */
  type: string;
}

/** Each trade's take, by the trade's id: one a trade, a new one replacing it */
export const shareVoice = createPersistentStore<{ byTrade: Record<string, VoiceTake> }>("sinktrades.share.voice.v1", { byTrade: {} });

const urlOf = (id: string) => `/api/voice/${encodeURIComponent(id)}`;

export async function keepVoice(trade: string, blob: Blob, seconds: number, cuts: number[]): Promise<VoiceTake> {
  const take: VoiceTake = { id: `${trade}~${Date.now().toString(36)}`, seconds, cuts, type: blob.type.split(";")[0] };
  const response = await fetch(urlOf(take.id), { method: "PUT", headers: { "Content-Type": take.type, [TRADE_HEADER]: "1" }, body: blob });
  if (!response.ok) {
    const answer = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(answer?.error ?? `Could not keep the recording (${response.status})`);
  }
  const old = shareVoice.get().byTrade[trade];
  shareVoice.set((book) => ({ byTrade: { ...book.byTrade, [trade]: take } }));
  if (old) void dropFile(old.id);
  return take;
}

const dropFile = (id: string) => fetch(urlOf(id), { method: "DELETE", headers: { [TRADE_HEADER]: "1" } }).catch(() => undefined);

export function removeVoice(trade: string): void {
  const old = shareVoice.get().byTrade[trade];
  if (!old) return;
  shareVoice.set((book) => {
    const byTrade = { ...book.byTrade };
    delete byTrade[trade];
    return { byTrade };
  });
  void dropFile(old.id);
}

let shared: AudioContext | null = null;
/** The page's one audio context, made when sound is first needed */
export function audioContext(): AudioContext {
  if (!shared || shared.state === "closed") shared = new AudioContext();
  return shared;
}

const decoded = new Map<string, Promise<AudioBuffer>>();
/** A take's sound, decoded once. A take recorded in another browser may not decode in this one */
export function loadVoice(id: string): Promise<AudioBuffer> {
  let load = decoded.get(id);
  if (!load) {
    load = fetch(urlOf(id)).then(async (response) => {
      if (!response.ok) throw new Error(response.status === 404 ? "The recording is no longer on this computer" : `Could not load the recording (${response.status})`);
      return audioContext().decodeAudioData(await response.arrayBuffer());
    });
    decoded.set(id, load);
    load.catch(() => decoded.delete(id));
    if (decoded.size > 4) decoded.delete(decoded.keys().next().value!);
  }
  return load;
}

export interface Playing {
  /** Seconds into the take, going on past its end at the clock's pace */
  time(): number;
  stop(): void;
}

/** Plays a take from `offset` seconds in. Null when the browser will not start sound now (no press yet) */
export async function playVoice(buffer: AudioBuffer, offset: number): Promise<Playing | null> {
  const ctx = audioContext();
  if (ctx.state !== "running") await Promise.race([ctx.resume(), new Promise((resolve) => setTimeout(resolve, 400))]);
  if (ctx.state !== "running") return null;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  const began = ctx.currentTime;
  if (offset < buffer.duration) source.start(0, Math.max(0, offset));
  return {
    time: () => offset + (ctx.currentTime - began),
    stop: () => {
      try {
        source.stop();
      } catch {
        // Never started: the film was past the take's end
      }
      source.disconnect();
    },
  };
}

export interface Mic {
  /** How loud it hears now, 0 to 1 */
  level(): number;
  /** Starts the take */
  begin(): void;
  /** Ends it and gives the recording; null when nothing was recorded */
  end(): Promise<Blob | null>;
  /** Lets the microphone go */
  close(): void;
}

/** Opens the microphone, which asks the browser's leave the first time. The take starts at `begin` */
export async function openMic(): Promise<Mic> {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new Error("This browser cannot record sound");
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
  if (!type) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error("This browser cannot record sound in a form the app keeps");
  }
  const ctx = audioContext();
  void ctx.resume();
  const from = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  from.connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  const recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 128_000 });
  const parts: Blob[] = [];
  recorder.ondataavailable = (event) => event.data.size && parts.push(event.data);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    from.disconnect();
    stream.getTracks().forEach((track) => track.stop());
  };
  return {
    level: () => {
      analyser.getByteTimeDomainData(samples);
      let peak = 0;
      for (const v of samples) peak = Math.max(peak, Math.abs(v - 128) / 128);
      return peak;
    },
    begin: () => recorder.state === "inactive" && recorder.start(),
    end: () =>
      new Promise((resolve) => {
        if (recorder.state === "inactive") return resolve(null);
        recorder.onstop = () => resolve(parts.length ? new Blob(parts, { type: type.split(";")[0] }) : null);
        recorder.stop();
      }),
    close,
  };
}
