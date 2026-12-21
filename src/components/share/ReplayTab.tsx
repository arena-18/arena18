"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePersistentStore } from "@/lib/persistentStore";
import { FORMATS, STYLE_NAMES, THEMES, VIDEO_SECONDS, type CardStyle, type CardView, type ShareLook } from "@/lib/share/card";
import { nextStop, planReel, reelCards, REEL_FINALE, REEL_FPS, REEL_WAIT, type ReelPlan, type ReelStop } from "@/lib/share/reel";
import { download, makeVideo, type VideoFile } from "./exportVideo";
import { paintReel, type ReelLook } from "./paintReel";
import { Chips, fileStem, FORMAT_OPTIONS, Group } from "./shareParts";
import { shareLook } from "./shareStore";
import { keepVoice, loadVoice, openMic, playVoice, removeVoice, shareVoice, type Mic, type Playing } from "./voice";

// The replay: the trade's cards as one short film, played here and made into a video file. It can carry the trader's
// voice: a take is recorded while the film plays, each press moving it on, and the film then follows that pace.

const STYLE_OPTIONS = (Object.keys(STYLE_NAMES) as CardStyle[]).map((value) => ({ value, name: STYLE_NAMES[value] }));

type Made = { phase: "idle" } | { phase: "working"; stage: string; share: number } | { phase: "done"; file: VideoFile; name: string } | { phase: "failed"; message: string };
/** A voice take being made: the microphone opening, the count before it, the take itself with its presses, keeping it */
type Take = { phase: "opening" } | { phase: "count"; n: number } | { phase: "on"; cuts: number[] } | { phase: "saving" };

const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** What the next press does, in a few words */
function stopWords(stop: ReelStop | null, plan: ReelPlan, views: readonly CardView[]): string {
  if (!stop) return "The result card";
  if (stop.kind === "step") return `Step ${plan.scenes[stop.scene].steps[stop.step ?? 0]?.n ?? ""}`;
  if (stop.kind === "cut") return `Zoom into ${views[stop.scene + 1]?.tf ?? "the next card"}`;
  return stop.kind === "fill" ? "Take the trade" : "The result card";
}

export function ReplayTab({ views, look, fonts, trade }: { views: CardView[]; look: ShareLook; fonts: number; trade: string }) {
  const video = look.video;
  const format = FORMATS[video.format];
  const theme = THEMES[video.style];
  const take = usePersistentStore(shareVoice).byTrade[trade] ?? null;
  const [rec, setRec] = useState<Take | null>(null);
  const cards = useMemo(() => reelCards(views), [views]);
  const recording = rec?.phase === "on" || rec?.phase === "count";
  const cuts = rec?.phase === "on" ? rec.cuts : null;
  const plan = useMemo(
    () => (recording ? planReel(cards, video.seconds, { seconds: 0, cuts: cuts ?? [], open: true }) : planReel(cards, video.seconds, take ? { seconds: take.seconds, cuts: take.cuts } : null)),
    [cards, video.seconds, take, recording, cuts],
  );
  const reelLook: ReelLook = useMemo(() => ({ measure: look.measure, show: { box: look.box, tags: look.tags, path: look.path, date: look.date, handle: true } }), [look.measure, look.box, look.tags, look.path, look.date]);

  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  const [fit, setFit] = useState(0.3);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [made, setMade] = useState<Made>({ phase: "idle" });
  const cancel = useRef(false);
  const working = made.phase === "working";
  const busy = working || rec !== null;

  // The take's sound, decoded for playing and for the video
  const [sound, setSound] = useState<{ id: string; buffer: AudioBuffer | null; error: string | null }>({ id: "", buffer: null, error: null });
  useEffect(() => {
    if (!take) return;
    let live = true;
    loadVoice(take.id).then(
      (buffer) => live && setSound({ id: take.id, buffer, error: null }),
      (error: unknown) => live && setSound({ id: take.id, buffer: null, error: error instanceof Error && !/decod/i.test(error.message) ? error.message : "This take cannot be played in this browser. It may have been recorded in another one." }),
    );
    return () => {
      live = false;
    };
  }, [take]);
  const voice = take && sound.id === take.id ? sound : null;
  const heard = useRef<Playing | null>(null);
  const hush = useCallback(() => {
    heard.current?.stop();
    heard.current = null;
  }, []);
  useEffect(() => hush, [hush]);

  // It plays once as the tab opens, unless motion is to be kept down (then it rests on the result) or it has a voice,
  // which a browser only lets start on a press
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) setT(plan.seconds);
    else if (!take) setPlaying(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setFit(Math.max(0.05, Math.min((el.clientWidth - 32) / format.w, (el.clientHeight - 32) / format.h, 1)));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [format.w, format.h]);

  useEffect(() => {
    if (!playing || busy) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      setT((was) => {
        // With its voice playing the film follows the sound's own clock, so the two never part
        const next = heard.current ? heard.current.time() : was + dt;
        if (next >= plan.seconds) {
          setPlaying(false);
          hush();
          return plan.seconds;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, busy, plan.seconds, hush]);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || working) return;
    paintReel(ctx, format.w, format.h, views, theme, plan, Math.min(t, plan.seconds), reelLook);
  }, [t, views, theme, plan, reelLook, format.w, format.h, fonts, working]);

  const pause = useCallback(() => {
    setPlaying(false);
    hush();
  }, [hush]);
  const toggle = useCallback(() => {
    if (busy) return;
    if (playing) return pause();
    const from = t >= plan.seconds - 0.05 ? 0 : t;
    setT(from);
    setPlaying(true);
    // Started inside the press, as browsers ask of sound
    if (voice?.buffer) void playVoice(voice.buffer, from).then((sounding) => (heard.current = sounding));
  }, [busy, playing, pause, t, plan.seconds, voice]);
  const seek = (to: number) => {
    pause();
    setT(to);
  };

  // ── Recording a take ──────────────────────────────────────────────────────────────────────────────────────────────
  const mic = useRef<Mic | null>(null);
  const began = useRef(0);
  const meter = useRef<HTMLDivElement | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const endTake = useCallback(
    async (keep: boolean) => {
      const m = mic.current;
      mic.current = null;
      const seconds = (performance.now() - began.current) / 1000;
      const pressed = rec?.phase === "on" ? rec.cuts : [];
      // Cancelled while the microphone was still being asked for: whatever answers later is let go
      asking.current++;
      if (!m) return setRec(null);
      if (!keep || rec?.phase !== "on") {
        void m.end().then(() => m.close());
        setRec(null);
        return setT(0);
      }
      setRec({ phase: "saving" });
      try {
        const blob = await m.end();
        m.close();
        // A recording of a few bytes is a file's header with no sound in it
        if (!blob || blob.size < 2000 || seconds < 1) throw new Error("The microphone gave no sound, so nothing was kept. Check it is not muted and that the browser may use it.");
        await keepVoice(trade, blob, seconds, pressed);
        setVoiceError(null);
      } catch (error) {
        setVoiceError(error instanceof Error ? error.message : "Could not keep the recording");
      }
      setRec(null);
      setT(0);
    },
    [rec, trade],
  );
  const asking = useRef(0);
  const record = async () => {
    if (busy) return;
    pause();
    setVoiceError(null);
    setRec({ phase: "opening" });
    const asked = ++asking.current;
    try {
      const opened = await openMic();
      if (asked !== asking.current) return opened.close();
      mic.current = opened;
      setT(0);
      setRec({ phase: "count", n: 3 });
    } catch (error) {
      if (asked !== asking.current) return;
      setRec(null);
      const name = error instanceof DOMException ? error.name : "";
      setVoiceError(name === "NotAllowedError" ? "The browser did not allow the microphone. Allow it for this page and try again." : name === "NotFoundError" ? "No microphone was found." : error instanceof Error ? error.message : "Could not open the microphone");
    }
  };
  // The count before a take, then the take starts with the film
  useEffect(() => {
    if (rec?.phase !== "count") return;
    const timer = setTimeout(() => {
      if (rec.n > 1) return setRec({ phase: "count", n: rec.n - 1 });
      mic.current?.begin();
      began.current = performance.now();
      setRec({ phase: "on", cuts: [] });
    }, 800);
    return () => clearTimeout(timer);
  }, [rec]);
  // While a take is on the film runs on its clock, holding at each stop until its press
  const on = rec?.phase === "on";
  useEffect(() => {
    if (!on && rec?.phase !== "count") return;
    let raf = 0;
    const tick = () => {
      if (meter.current && mic.current) meter.current.style.width = `${Math.round(Math.min(1, mic.current.level() * 1.6) * 100)}%`;
      if (on) setT((performance.now() - began.current) / 1000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [on, rec?.phase]);
  // Pressed through to the result card: the take ends itself once that has been held
  useEffect(() => {
    if (on && plan.finale.start < REEL_WAIT && t >= plan.finale.start + REEL_FINALE) void endTake(true);
  }, [on, plan.finale.start, t, endTake]);
  useEffect(
    () => () => {
      mic.current?.close();
      mic.current = null;
    },
    [],
  );
  const press = useCallback(() => {
    setRec((was) => (was?.phase === "on" ? { phase: "on", cuts: [...was.cuts, (performance.now() - began.current) / 1000] } : was));
  }, []);
  const upcoming = on ? nextStop(plan, t) : null;
  const pressedAll = on && cuts !== null && cuts.length >= plan.stops.length;
  const waiting = !!upcoming && upcoming.at >= REEL_WAIT;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (rec) {
        // A take owns the keys: the studio must not close under it
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopImmediatePropagation();
          void endTake(false);
        } else if (on && (event.code === "Space" || event.key === "ArrowRight" || event.key === "Enter")) {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (!event.repeat) press();
        }
        return;
      }
      if (target && target.tagName === "BUTTON") return;
      if (event.code === "Space") {
        event.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [toggle, rec, on, press, endTake]);

  // A change to the film makes the file made before it out of date
  useEffect(() => {
    setMade((was) => (was.phase === "working" ? was : { phase: "idle" }));
  }, [views, video.seconds, video.format, video.style, reelLook, take]);

  const setVideo = (change: Partial<ShareLook["video"]>) => shareLook.set((was) => ({ ...was, video: { ...was.video, ...change } }));

  const make = async () => {
    cancel.current = false;
    pause();
    setMade({ phase: "working", stage: "Getting ready", share: 0 });
    try {
      const file = await makeVideo({
        width: format.w,
        height: format.h,
        seconds: plan.seconds,
        fps: REEL_FPS,
        paint: (ctx, at) => paintReel(ctx, format.w, format.h, views, theme, plan, at, reelLook),
        onProgress: (stageName, share) => setMade({ phase: "working", stage: stageName, share }),
        cancelled: () => cancel.current,
        audio: voice?.buffer ?? null,
      });
      if (!file) return setMade({ phase: "idle" });
      const name = `${fileStem(views[views.length - 1])}-replay.${file.kind}`;
      setMade({ phase: "done", file, name });
      download(file.blob, name);
    } catch (error) {
      setMade({ phase: "failed", message: error instanceof Error ? error.message : "The video could not be made" });
    }
  };

  const share = async (file: VideoFile, name: string) => {
    const data = { files: [new File([file.blob], name, { type: file.blob.type })] };
    try {
      if (navigator.canShare?.(data)) await navigator.share(data);
      else download(file.blob, name);
    } catch {
      // Closed without sharing
    }
  };

  const shown = Math.min(t, plan.seconds);
  const stale = !!take && take.cuts.length !== plan.stops.length;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div ref={stage} className="relative flex min-h-0 flex-1 items-center justify-center bg-surface-2">
          <canvas
            ref={canvas}
            width={format.w}
            height={format.h}
            onClick={on ? press : toggle}
            aria-label={on ? "The replay. Click to move on" : "The replay. Click to play or pause"}
            className="cursor-pointer rounded-md shadow-lg"
            style={{ width: format.w * fit, height: format.h * fit }}
          />
          {rec?.phase === "count" && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-bg/60" role="status">
              <span className="tabular font-mono text-7xl font-semibold">{rec.n}</span>
              <span className="text-xs text-muted">Recording starts with the replay</span>
            </div>
          )}
          {on && (
            <>
              <div className="pointer-events-none absolute left-4 top-4 flex items-center gap-2 rounded-full bg-bg/90 px-3 py-1 text-xs shadow" role="status">
                <span className="h-2 w-2 animate-pulse rounded-full bg-loss" />
                <span className="tabular font-mono">REC {clock(t)}</span>
              </div>
              <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
                <span className={`rounded-full px-4 py-1.5 text-xs shadow ${waiting ? "bg-accent font-medium text-accent-text" : "bg-bg/90 text-muted"}`}>
                  {pressedAll ? "Ending on the result card…" : `Space · ${stopWords(upcoming, plan, views)}`}
                </span>
              </div>
            </>
          )}
        </div>
        <div className="flex items-center gap-3 border-t border-line px-4 py-2">
          <button type="button" onClick={toggle} disabled={busy} className="w-16 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-text disabled:opacity-50">
            {playing ? "Pause" : t >= plan.seconds - 0.05 ? "Replay" : "Play"}
          </button>
          <input
            type="range"
            min={0}
            max={on ? Math.max(t, 1) : plan.seconds}
            step={0.01}
            value={on ? t : shown}
            disabled={busy}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label="Where the replay is"
            className="min-w-0 flex-1 accent-[var(--accent)]"
          />
          <span className="tabular w-24 text-right font-mono text-xs text-muted">{rec ? clock(on ? t : 0) : `${clock(shown)} / ${clock(plan.seconds)}`}</span>
        </div>
      </div>
      <aside className="flex w-72 shrink-0 flex-col overflow-y-auto border-l border-line bg-surface">
        <Group title="Your voice">
          {rec?.phase === "on" ? (
            <>
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
                <div ref={meter} className="h-full bg-accent" style={{ width: 0 }} />
              </div>
              <button type="button" onClick={(e) => (e.currentTarget.blur(), press())} disabled={pressedAll} className="rounded-md bg-accent px-3 py-2 text-left text-xs font-medium text-accent-text disabled:opacity-50">
                {pressedAll ? "Ending on the result card…" : `Next: ${stopWords(upcoming, plan, views)}`}
                <span className="float-right font-mono opacity-70">Space</span>
              </button>
              <div className="flex gap-2">
                <button type="button" onClick={() => void endTake(true)} className="rounded-md border border-line px-2 py-1 text-xs hover:border-text">
                  Stop and keep
                </button>
                <button type="button" onClick={() => void endTake(false)} className="rounded-md border border-line px-2 py-1 text-xs text-muted hover:border-text hover:text-text">
                  Cancel (Esc)
                </button>
              </div>
              <p className="text-xs leading-snug text-muted">Talk it through. Each press moves the film on when you are ready; candles and the trade play at their own pace between presses.</p>
            </>
          ) : rec ? (
            <>
              {rec.phase === "opening" && (
                <button type="button" onClick={() => void endTake(false)} className="self-start rounded-md border border-line px-2 py-1 text-xs hover:border-text">
                  Cancel
                </button>
              )}
              {rec.phase === "count" && (
                <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
                  <div ref={meter} className="h-full bg-accent" style={{ width: 0 }} />
                </div>
              )}
              <p className="text-xs text-muted">{rec.phase === "opening" ? "Waiting for the microphone…" : rec.phase === "count" ? "Say something: the bar shows what the microphone hears." : "Keeping the take…"}</p>
            </>
          ) : take ? (
            <>
              <p className="text-xs">
                A take of {clock(take.seconds)}, {take.cuts.length} {take.cuts.length === 1 ? "press" : "presses"}. The replay and the video follow it.
              </p>
              {voice?.error && <p className="text-xs text-loss">{voice.error}</p>}
              {stale && (
                <p className="text-xs leading-snug text-muted">
                  The story has changed since: it has {plan.stops.length} stops now. Record again to pace it all by your voice.
                </p>
              )}
              <div className="flex gap-2">
                <button type="button" onClick={record} disabled={working} className="rounded-md border border-line px-2 py-1 text-xs hover:border-text disabled:opacity-50">
                  Record again
                </button>
                <button type="button" onClick={() => (pause(), removeVoice(trade), setVoiceError(null), setT(0))} disabled={working} className="rounded-md border border-line px-2 py-1 text-xs text-loss hover:border-loss disabled:opacity-50">
                  Remove
                </button>
              </div>
            </>
          ) : (
            <>
              <button type="button" onClick={record} disabled={working} className="rounded-md border border-line px-3 py-2 text-xs font-medium hover:border-text disabled:opacity-50">
                Record your voice
              </button>
              <p className="text-xs leading-snug text-muted">
                Explain the trade while the replay plays. Press Space to move on: {plan.stops.length} stops here (each step, each zoom into the next card, the trade, the result). The video then follows your pace. The recording stays on this
                computer.
              </p>
            </>
          )}
          {voiceError && <p className="text-xs text-loss">{voiceError}</p>}
        </Group>
        <Group title="Video">
          <span className="text-xs text-muted">Length</span>
          {take ? (
            <p className="text-xs">Paced by your voice · {clock(plan.seconds)}</p>
          ) : (
            <>
              <Chips label="Length" options={VIDEO_SECONDS.map((value) => ({ value, name: `${value}s` }))} value={video.seconds} onChange={(seconds) => setVideo({ seconds })} />
              {!rec && plan.seconds > video.seconds + 0.5 && <p className="text-[11px] leading-snug text-muted">Runs {clock(plan.seconds)}: its steps need that long to be read.</p>}
            </>
          )}
          <span className="text-xs text-muted">Shape</span>
          <Chips label="Shape" options={FORMAT_OPTIONS} value={video.format} onChange={(next) => setVideo({ format: next })} />
          <span className="text-xs text-muted">Style</span>
          <Chips label="Style" options={STYLE_OPTIONS} value={video.style} onChange={(style) => setVideo({ style })} />
        </Group>
        <Group title="Scenes">
          <ol className="flex flex-col gap-1 text-xs">
            {plan.scenes.map((scene, i) => {
              const view = views[i];
              const steps = scene.steps.length;
              return (
                <li key={scene.card}>
                  <button type="button" disabled={busy || scene.start >= REEL_WAIT} onClick={() => seek(scene.start + (i === 0 ? 0 : 1.2))} className="flex w-full justify-between rounded-md px-2 py-1 text-left hover:bg-surface-2">
                    <span>
                      {view.other ? `${view.symbol} ` : ""}
                      {view.tf} {scene.kind === "entry" ? "· the trade" : view.title ? `· ${view.title}` : view.before ? "· to the entry" : "· context"}
                      {steps ? <span className="text-muted"> · {steps} {steps === 1 ? "step" : "steps"}</span> : null}
                    </span>
                    <span className="tabular font-mono text-muted">{scene.start >= REEL_WAIT ? "" : clock(scene.start)}</span>
                  </button>
                </li>
              );
            })}
            <li>
              <button type="button" disabled={busy || plan.finale.start >= REEL_WAIT} onClick={() => seek(Math.min(plan.seconds, plan.finale.start + 1.9))} className="flex w-full justify-between rounded-md px-2 py-1 text-left hover:bg-surface-2">
                <span>Result</span>
                <span className="tabular font-mono text-muted">{plan.finale.start >= REEL_WAIT ? "" : clock(plan.finale.start)}</span>
              </button>
            </li>
          </ol>
          <p className="text-xs text-muted">Each card zooms into the next. Add cards, order them and number steps under Cards.</p>
        </Group>
        <Group title="Make the video">
          {made.phase === "working" ? (
            <>
              <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={Math.round(made.share * 100)} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full bg-accent" style={{ width: `${Math.round(made.share * 100)}%` }} />
              </div>
              <div className="flex items-center justify-between text-xs text-muted">
                <span>
                  {made.stage} {Math.round(made.share * 100)}%
                </span>
                <button type="button" onClick={() => (cancel.current = true)} className="hover:text-text">
                  Cancel
                </button>
              </div>
            </>
          ) : (
            <button type="button" onClick={make} disabled={rec !== null} className="rounded-md bg-accent px-3 py-2 text-xs font-medium text-accent-text disabled:opacity-50">
              {made.phase === "done" ? "Make it again" : `Make video · ${format.w}×${format.h}`}
            </button>
          )}
          {made.phase === "done" && (
            <>
              <p className="text-xs text-muted">
                Saved as {made.name} ({(made.file.blob.size / 1_000_000).toFixed(1)} MB){made.file.how === "recorded" ? ", recorded as it played because this browser could not encode it frame by frame" : ""}
                {made.file.silent ? ". It has no sound: this browser could not encode the voice" : ""}.
              </p>
              <div className="flex gap-2">
                <button type="button" onClick={() => download(made.file.blob, made.name)} className="rounded-md border border-line px-2 py-1 text-xs hover:border-text">
                  Download again
                </button>
                <button type="button" onClick={() => share(made.file, made.name)} className="rounded-md border border-line px-2 py-1 text-xs hover:border-text">
                  Share…
                </button>
              </div>
            </>
          )}
          {made.phase === "failed" && <p className="text-xs text-loss">{made.message}</p>}
          <p className="text-xs text-muted">
            MP4, {REEL_FPS} frames a second, {take ? (voice?.buffer ? "with your voice" : "no sound until the take loads") : "no sound"}. Made in this browser; nothing is uploaded.
          </p>
        </Group>
      </aside>
    </div>
  );
}
