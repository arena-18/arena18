/**
 * The Arena 18 logo: ARENA and a boxed 18 in stencil capitals, in the colour of its text (volt on dark, ink on light
 * through `text-accent`). `size` is its font size; `solo` is the boxed 18 alone, for a bar with no room.
 */
export function Brand({ size = 18, solo = false, className = "" }: { size?: number; solo?: boolean; className?: string }) {
  return (
    <span className={`brand-mark ${className}`} data-solo={solo ? "" : undefined} style={{ fontSize: size }} role="img" aria-label="Arena 18">
      {!solo && <span>Arena</span>}
      <b>18</b>
    </span>
  );
}
