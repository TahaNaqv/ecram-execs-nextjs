/**
 * Ref-counted document scroll lock. Nested modals/drawers share one lock; the last unlock
 * restores the previous overflow. Assigning "unset" left the page stuck after some closes.
 */
let locks = 0;
let priorBody = "";
let priorHtml = "";

export function lockScroll() {
  if (typeof document === "undefined") return;
  if (locks === 0) {
    priorBody = document.body.style.overflow;
    priorHtml = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
  }
  locks += 1;
}

export function unlockScroll() {
  if (typeof document === "undefined") return;
  locks = Math.max(0, locks - 1);
  if (locks > 0) return;
  document.body.style.overflow = priorBody;
  document.documentElement.style.overflow = priorHtml;
  priorBody = "";
  priorHtml = "";
}

/** Drop every lock (route change / hard recovery). */
export function clearScrollLocks() {
  if (typeof document === "undefined") return;
  locks = 0;
  document.body.style.overflow = priorBody || "";
  document.documentElement.style.overflow = priorHtml || "";
  priorBody = "";
  priorHtml = "";
}
