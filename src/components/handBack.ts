// The chart's keys after a click on a control (16 Dec 2026, found arming a Risk-Sync trade: a box ticked or a list picked
// from kept the keyboard, so Long, Enter and the rest did nothing until the chart was clicked). A checkbox, radio or
// list changed with the pointer lets go of the keyboard, and so does a button clicked (Chrome leaves it there, so Enter
// pressed the button again rather than placing the trade; Safari never gives it); one changed from the keyboard keeps it, and so does everything
// in a dialog.

/** Whether a control just changed or clicked gives the keyboard back to the page */
export function givesBack(el: { tagName: string; type?: string; inDialog: boolean }, pointer: boolean): boolean {
  if (!pointer || el.inDialog) return false;
  return el.tagName === "SELECT" || el.tagName === "BUTTON" || (el.tagName === "INPUT" && (el.type === "checkbox" || el.type === "radio"));
}

/** Watches the page; returns what stops it */
export function watchHandBack(doc: Document): () => void {
  let pointer = false;
  const onPointer = () => (pointer = true);
  const onKey = () => (pointer = false);
  const onChange = (event: Event) => {
    const el = event.target;
    if (!(el instanceof HTMLElement)) return;
    const type = el instanceof HTMLInputElement ? el.type : undefined;
    if (givesBack({ tagName: el.tagName, type, inDialog: !!el.closest("[role=dialog],[role=alertdialog]") }, pointer)) el.blur();
  };
  const onClick = (event: Event) => {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (!button || doc.activeElement !== button) return;
    if (givesBack({ tagName: "BUTTON", inDialog: !!button.closest("[role=dialog],[role=alertdialog]") }, pointer)) button.blur();
  };
  doc.addEventListener("click", onClick);
  doc.addEventListener("pointerdown", onPointer, true);
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("change", onChange);
  return () => {
    doc.removeEventListener("pointerdown", onPointer, true);
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("change", onChange);
    doc.removeEventListener("click", onClick);
  };
}
