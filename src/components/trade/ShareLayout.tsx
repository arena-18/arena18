"use client";

import { useEffect, useState } from "react";
import { chartLook } from "@/lib/chartLook";
import { indicatorStore } from "@/lib/indicators/chartIndicators";
import { getIndicator } from "@/lib/indicators/registry";
import type { LayoutSnapshot, SavedLayout } from "@/lib/market/layouts";
import { lookToShare, readLayoutCode, sameLook, writeLayoutCode, type ReadResult } from "@/lib/market/shareLayout";
import { usePersistentStore } from "@/lib/persistentStore";
import { addShared } from "./layoutKeeper";

// Sending a layout to someone and loading theirs, inside the Layouts menu (16 Dec 2026). The code is made as the panel
// opens, since a browser only lets a page copy within the press itself.

const primary = "rounded-md bg-accent px-2.5 py-1 text-[12px] font-medium text-accent-text disabled:opacity-40";

function Back({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="mb-2 flex items-center gap-1">
      <button type="button" onClick={onBack} aria-label="Back to the layouts" className="flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-surface-2 hover:text-text">
        ‹
      </button>
      <p className="truncate font-medium">{title}</p>
    </div>
  );
}

/** The charts and, under each, its indicators by name */
function Contents({ snap }: { snap: LayoutSnapshot }) {
  return (
    <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto rounded-md bg-surface-2 px-2 py-1.5">
      {snap.panes.map((p, i) => {
        const names = (snap.indicators[i] ?? []).flatMap((x) => getIndicator(x.definitionId)?.name ?? []);
        return (
          <li key={i}>
            <span className="block font-mono text-[11px]">
              {p.symbol} {p.timeframe}
            </span>
            <span className="block text-[11px] leading-snug text-muted">{names.length ? names.join(", ") : "No indicators"}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function ShareLayout({ layout, onBack }: { layout: SavedLayout; onBack: () => void }) {
  const [code, setCode] = useState("");
  const [said, setSaid] = useState<"copied" | "failed" | null>(null);

  useEffect(() => {
    let live = true;
    writeLayoutCode(layout.name, layout, lookToShare(chartLook.get()), indicatorStore.get().folded).then(
      (c) => live && setCode(c),
      () => live && setSaid("failed"),
    );
    return () => {
      live = false;
    };
  }, [layout]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setSaid("copied");
    } catch {
      setSaid("failed");
    }
  };
  return (
    <div>
      <Back title={`Share ${layout.name}`} onBack={onBack} />
      <Contents snap={layout} />
      <div className="mt-2 flex items-center gap-2">
        <button type="button" disabled={!code} onClick={copy} className={primary}>
          {said === "copied" ? "Copied ✓" : "Copy code"}
        </button>
        <span className="text-[11px] text-muted" role="status">
          {said === "copied" ? "Now paste it in a message." : ""}
        </span>
      </div>
      {said === "failed" && (
        <label className="mt-2 block text-[11px] text-muted">
          {code ? "Your browser wouldn't copy it. Select it here:" : "The code couldn't be made. Update your browser and try again."}
          {code && <textarea readOnly value={code} onFocus={(e) => e.target.select()} rows={3} className="mt-1 w-full resize-none break-all rounded border border-line bg-surface p-1.5 font-mono text-[10px] text-text" />}
        </label>
      )}
      <p className="mt-2 text-[10px] leading-snug text-muted">
        They press Layouts, then Load a code. Has your charts, indicators with their settings, and candle colours. No accounts, risk, trades or drawings.
      </p>
    </div>
  );
}

export function LoadLayout({ onBack, onLoaded }: { onBack: () => void; onLoaded: () => void }) {
  const [text, setText] = useState("");
  const [read, setRead] = useState<ReadResult | null>(null);
  const [withLook, setWithLook] = useState(true);
  const mine = usePersistentStore(chartLook);

  useEffect(() => {
    let live = true;
    if (!text.trim()) {
      setRead(null);
      return;
    }
    void readLayoutCode(text).then((r) => live && setRead(r));
    return () => {
      live = false;
    };
  }, [text]);

  const shared = read?.ok ? read.shared : null;
  const otherLook = !!shared?.look && !sameLook(shared.look, lookToShare(mine));
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!shared) return;
        addShared(shared, withLook);
        onLoaded();
      }}
    >
      <Back title={shared ? shared.name : "Load a code"} onBack={onBack} />
      {!shared && (
        <textarea
          autoFocus
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={3}
          spellCheck={false}
          aria-label="Layout code"
          placeholder="Paste the code you were sent"
          className="w-full resize-none break-all rounded-md border border-line bg-surface p-2 font-mono text-[11px] outline-none focus:border-accent"
        />
      )}
      {read && !read.ok && (
        <p role="alert" className="mt-1 text-[11px] text-loss">
          {read.why}
        </p>
      )}
      {shared && (
        <>
          <Contents snap={shared.snap} />
          {shared.missing > 0 && (
            <p className="mt-2 text-[11px] leading-snug text-warn">
              {shared.missing} indicator{shared.missing === 1 ? "" : "s"} left out: your version doesn&apos;t have {shared.missing === 1 ? "it" : "them"}. Update Arena 18, then load the code again.
            </p>
          )}
          {otherLook && (
            <label className="mt-2 flex items-start gap-2">
              <input type="checkbox" checked={withLook} onChange={(event) => setWithLook(event.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
              <span>
                Use their candles and colours
                <span className="block text-[10px] text-muted">On all your charts. Yours is saved under Chart style.</span>
              </span>
            </label>
          )}
          <button type="submit" autoFocus className={`${primary} mt-2`}>
            Add layout
          </button>
          <p className="mt-2 text-[10px] leading-snug text-muted">Opens as a new layout. Yours stay as they are.</p>
        </>
      )}
    </form>
  );
}
