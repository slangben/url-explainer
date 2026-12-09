"use client";

import { ANALYTICS_EVENTS, trackEvent } from "../lib/analytics";

// The theme lives in the <html> class (set by the inline script before
// hydration). CSS shows the button for the current theme, so nothing here
// needs to know it: no state, no flash, no hydration mismatch.

function toggle() {
  const dark = document.documentElement.classList.toggle("dark");
  document.documentElement.classList.toggle("light", !dark);
  localStorage.setItem("theme", dark ? "dark" : "light");
  trackEvent(ANALYTICS_EVENTS.themeToggled);
}

const BUTTON =
  "fixed top-6 left-6 z-50 items-center justify-center w-9 h-9 rounded-full border border-zinc-200 bg-white shadow-sm transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800";

export default function ThemeToggle() {
  return (
    <>
      {/* Light theme: the moon switches to dark. */}
      <button onClick={toggle} title="Switch to dark mode" className={`${BUTTON} flex dark:hidden`}>
        <svg viewBox="0 0 24 24" className="w-4 h-4 text-zinc-400" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
        </svg>
      </button>
      {/* Dark theme: the sun switches to light. */}
      <button onClick={toggle} title="Switch to light mode" className={`${BUTTON} hidden dark:flex`}>
        <svg viewBox="0 0 16 16" className="w-4 h-4 text-zinc-400" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="8" cy="8" r="3" />
          <path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3.05 3.05l1.06 1.06M11.89 11.89l1.06 1.06M11.89 4.11l1.06-1.06M3.05 12.95l1.06-1.06" />
        </svg>
      </button>
    </>
  );
}
