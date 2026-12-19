import type { ReactNode } from "react";
import type { Tool } from "@/lib/drawings/model";

// The drawing tools' icons, drawn on an 18-point grid with one stroke weight, so the rail reads as one set.

const svg = (children: ReactNode) => (
  <svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);
const dot = (cx: number, cy: number) => <circle cx={cx} cy={cy} r="1.6" fill="currentColor" stroke="none" />;

export const TOOL_ICONS: Record<Tool, ReactNode> = {
  cursor: svg(<path d="M5 3l8.5 7.2-4 .4 2.3 4.4-1.7.9-2.3-4.4L5 14.2z" />),
  trend: svg(
    <>
      <path d="M4 14L14 4" />
      {dot(4, 14)}
      {dot(14, 4)}
    </>,
  ),
  ray: svg(
    <>
      <path d="M4 14L16.5 1.5" />
      {dot(4, 14)}
      {dot(10, 8)}
    </>,
  ),
  extended: svg(
    <>
      <path d="M1.5 16.5L16.5 1.5" />
      {dot(6, 12)}
      {dot(12, 6)}
    </>,
  ),
  arrow: svg(
    <>
      <path d="M4 14L14 4" />
      <path d="M8.5 4H14v5.5" />
    </>,
  ),
  hline: svg(
    <>
      <path d="M1.5 9h15" />
      {dot(9, 9)}
    </>,
  ),
  hray: svg(
    <>
      <path d="M5 9h11.5" />
      {dot(5, 9)}
    </>,
  ),
  dol: svg(
    <>
      <path d="M5 11h2.5M10 11h2.5M15 11h1.5" />
      {dot(5, 11)}
      <path d="M12 3.5v4M10.2 5.8 12 7.6l1.8-1.8" />
    </>,
  ),
  vline: svg(
    <>
      <path d="M9 1.5v15" />
      {dot(9, 9)}
    </>,
  ),
  rect: svg(<rect x="3" y="4.5" width="12" height="9" rx="0.5" />),
  // Three candles, the gap between the first's top and the third's bottom shaded
  fvg: svg(
    <>
      <rect x="9" y="6.5" width="7.5" height="3" fill="currentColor" fillOpacity="0.3" stroke="none" />
      <path d="M3 9.5v6M7.5 3v13M12 2v4.5" />
      <rect x="2" y="11" width="2" height="3" rx="0.3" fill="currentColor" stroke="none" />
      <rect x="6.5" y="5" width="2" height="8" rx="0.3" fill="currentColor" stroke="none" />
      <rect x="11" y="2.5" width="2" height="3" rx="0.3" fill="currentColor" stroke="none" />
    </>,
  ),
  // A line at the middle, the half under it shaded
  half: svg(
    <>
      <rect x="3" y="9" width="12" height="5.5" fill="currentColor" fillOpacity="0.3" stroke="none" />
      <path d="M3 9h12" />
      <path d="M3 3.5h12M3 14.5h12" strokeOpacity="0.45" strokeDasharray="1.5 2" />
    </>,
  ),
  fib: svg(
    <>
      <path d="M2 4h14M2 7.5h14M2 10.5h14M2 14h14" />
      <path d="M3 14L15 4" strokeDasharray="1.5 2" />
    </>,
  ),
  range: svg(
    <>
      <path d="M3 3.5h12M3 14.5h12" />
      <path d="M9 5.5v7M6.8 7.7L9 5.5l2.2 2.2M6.8 10.3L9 12.5l2.2-2.2" />
    </>,
  ),
  text: svg(<path d="M4 4.5h10M9 4.5V14M7 14h4" />),
  callout: svg(
    <>
      <rect x="6" y="2.5" width="10" height="7" rx="1.5" />
      <path d="M8 9.5L3 15" />
      {dot(3, 15)}
    </>,
  ),
  long: svg(
    <>
      <rect x="3" y="3" width="12" height="6" rx="0.5" fill="var(--color-gain-bg, #089981)" fillOpacity="0.35" stroke="none" />
      <rect x="3" y="9" width="12" height="6" rx="0.5" fill="var(--color-loss-bg, #f23645)" fillOpacity="0.35" stroke="none" />
      <path d="M3 9h12" />
    </>,
  ),
  short: svg(
    <>
      <rect x="3" y="3" width="12" height="6" rx="0.5" fill="var(--color-loss-bg, #f23645)" fillOpacity="0.35" stroke="none" />
      <rect x="3" y="9" width="12" height="6" rx="0.5" fill="var(--color-gain-bg, #089981)" fillOpacity="0.35" stroke="none" />
      <path d="M3 9h12" />
    </>,
  ),
};

export const MagnetIcon = ({ strong }: { strong: boolean }) =>
  svg(
    <>
      <path d="M4.5 3v6a4.5 4.5 0 009 0V3h-3v6a1.5 1.5 0 01-3 0V3z" fill={strong ? "currentColor" : "none"} fillOpacity={strong ? 0.25 : 0} />
      <path d="M4.5 5.5h3M10.5 5.5h3" />
    </>,
  );

export const EyeIcon = ({ off }: { off?: boolean }) =>
  svg(
    <>
      <path d="M1.5 9S4.2 4 9 4s7.5 5 7.5 5-2.7 5-7.5 5S1.5 9 1.5 9z" />
      <circle cx="9" cy="9" r="2.2" />
      {off && <path d="M3 15L15 3" />}
    </>,
  );

export const LockIcon = ({ open }: { open?: boolean }) =>
  svg(
    <>
      <rect x="4" y="8" width="10" height="7.5" rx="1.2" />
      <path d={open ? "M6.5 8V5.5a2.5 2.5 0 015-1" : "M6.5 8V5.5a2.5 2.5 0 015 0V8"} />
    </>,
  );

export const ListIcon = () => svg(<path d="M6.5 5h9M6.5 9h9M6.5 13h9M3 5h.5M3 9h.5M3 13h.5" />);

export const TrashIcon = () => svg(<path d="M3.5 5h11M7 5V3.5h4V5M5 5l.8 10h6.4L13 5M7.8 8v4.5M10.2 8v4.5" />);


export const UndoIcon = () => svg(<path d="M6.5 4.5L3 8l3.5 3.5M3 8h7.5a4.5 4.5 0 010 9H8" />);

export const RedoIcon = () => svg(<path d="M11.5 4.5L15 8l-3.5 3.5M15 8H7.5a4.5 4.5 0 000 9H10" />);

export const CopyIcon = () => svg(<path d="M6 6h8.5v9H6zM3.5 12V3h8.5" />);
