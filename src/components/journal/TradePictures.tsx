"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { newPictureId, pictureLabel, picturesOf, putScreenshots, readImage, removeScreenshot, screenshotUrl, useScreenshotIds } from "@/lib/journal/screenshots";

// A trade's chart pictures in its drawer (4 Dec 2026): the ones the Trade page took as it went in and came out, and any
// the trader adds (paste, drop, or pick a file). A click shows one full size, ← and → through them, Esc to close.

/** What the app's own pictures are called here: a paper or backtest trade's entry and exit */
const label = (id: string) => (id.endsWith("~armed") ? "At entry" : id.endsWith("~closed") ? "At exit" : pictureLabel(id));

export function TradePictures({ keyOf }: { keyOf: string }) {
  const ids = useScreenshotIds();
  const shown = picturesOf(ids, keyOf);
  const [big, setBig] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);

  const add = async (files: FileList | File[]) => {
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    if (!images.length) return;
    setBusy(true);
    try {
      const items = await Promise.all(images.map(async (file, i) => ({ id: newPictureId(keyOf, "added", Date.now() + i), image: await readImage(file) })));
      await putScreenshots(items);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`flex flex-col gap-1.5 rounded-md ${drag ? "outline-dashed outline-1 outline-accent" : ""}`}
      onPaste={(event) => {
        if (event.clipboardData.files.length) {
          event.preventDefault();
          void add(event.clipboardData.files);
        }
      }}
      onDragOver={(event) => {
        event.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDrag(false);
        void add(event.dataTransfer.files);
      }}
    >
      <div className="flex items-center justify-between text-muted">
        <span>Chart{shown.length === 1 ? "" : "s"}</span>
        <label className="cursor-pointer hover:text-text">
          {busy ? "Adding…" : "Add picture"}
          <input type="file" accept="image/*" multiple className="sr-only" onChange={(event) => event.target.files && void add(event.target.files)} />
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="rounded-md border border-dashed border-line px-3 py-4 text-center text-muted">
          No picture of this trade. Trades placed on the Trade page from now on get one as they go in and come out. Paste or drop one here.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {shown.map((id, i) => (
            <button key={id} type="button" onClick={() => setBig(i)} className="group flex flex-col gap-1 text-left" title="Show it full size">
              {/* eslint-disable-next-line @next/next/no-img-element -- pictures from this computer, any size */}
              <img
                src={screenshotUrl(id)}
                alt={label(id)}
                loading="lazy"
                className="aspect-video w-full rounded-md border border-line bg-surface object-contain group-hover:border-text"
              />
              <span className="text-[11px] text-muted">{label(id)}</span>
            </button>
          ))}
        </div>
      )}
      {big !== null && shown[big] && <Viewer ids={shown} at={big} onAt={setBig} onClose={() => setBig(null)} />}
    </div>
  );
}

function Viewer({ ids, at, onAt, onClose }: { ids: string[]; at: number; onAt(i: number): void; onClose(): void }) {
  const id = ids[at];
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      } else if (event.key === "ArrowLeft" && at > 0) onAt(at - 1);
      else if (event.key === "ArrowRight" && at < ids.length - 1) onAt(at + 1);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [at, ids.length, onAt, onClose]);
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/85 p-4"
      role="dialog"
      aria-label={label(id)}
      onMouseDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="mb-2 flex items-center gap-3 text-sm text-white/80">
        <span className="font-medium text-white">{label(id)}</span>
        <span>
          {at + 1} of {ids.length}
        </span>
        <div className="flex-1" />
        <button
          type="button"
          className="rounded-md px-2 py-1 hover:bg-white/10"
          onClick={() => {
            if (!window.confirm("Remove this picture? It can't be brought back.")) return;
            void removeScreenshot(id);
            if (ids.length <= 1) onClose();
            else onAt(Math.max(0, at - 1));
          }}
        >
          Remove
        </button>
        <button type="button" className="rounded-md px-2 py-1 hover:bg-white/10" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center gap-3" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
        <button
          type="button"
          disabled={at === 0}
          onClick={() => onAt(at - 1)}
          className="text-3xl text-white/70 hover:text-white disabled:opacity-20"
          aria-label="Picture before"
        >
          ‹
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element -- pictures from this computer, any size */}
        <img src={screenshotUrl(id)} alt={label(id)} className="max-h-full min-w-0 max-w-full rounded-md object-contain" />
        <button
          type="button"
          disabled={at === ids.length - 1}
          onClick={() => onAt(at + 1)}
          className="text-3xl text-white/70 hover:text-white disabled:opacity-20"
          aria-label="Picture after"
        >
          ›
        </button>
      </div>
    </div>,
    document.body,
  );
}
