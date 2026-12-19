// The app's theme: the system's light or dark, or one picked here. "oled" is
// the dark theme on true black, for OLED screens. It is this browser's alone
// (a screen's choice, like its brightness), so it is kept in the browser's own
// storage under a key the synced store does not take ("sinktrades." keys are
// sent to the computer), and applied by an inline script before the first
// paint (THEME_SCRIPT, in the root layout).

export type ThemeChoice = "system" | "light" | "dark" | "oled";

export const THEME_KEY = "st.theme";

export const THEME_CHOICES: [ThemeChoice, string][] = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
  ["oled", "OLED black"],
];

const isChoice = (value: unknown): value is ThemeChoice => value === "system" || value === "light" || value === "dark" || value === "oled";

/** Runs before the page paints: puts the theme picked on <html>. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(t==="light"||t==="dark"||t==="oled")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

const listeners = new Set<() => void>();

export function themeChoice(): ThemeChoice {
  if (typeof window === "undefined") return "system";
  try {
    const kept = localStorage.getItem(THEME_KEY);
    return isChoice(kept) ? kept : "system";
  } catch {
    return "system";
  }
}

function apply(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", choice);
}

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Storage blocked: the theme still holds for this page
  }
  apply(choice);
  for (const listener of listeners) listener();
}

/** Whether the page is drawn dark now, by the theme picked or the system's. */
export function darkNow(): boolean {
  if (typeof window === "undefined") return false;
  const picked = document.documentElement.getAttribute("data-theme");
  if (picked === "light") return false;
  if (picked === "dark" || picked === "oled") return true;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/**
 * Calls back whenever the colours on the page change: the theme picked here,
 * in another tab of this browser, or the system's light and dark.
 */
export function onThemeChange(listener: () => void): () => void {
  listeners.add(listener);
  const scheme = window.matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_KEY) return;
    apply(themeChoice());
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    scheme.removeEventListener("change", listener);
    window.removeEventListener("storage", onStorage);
  };
}
