/**
 * The Mollie tab for Book and pay on the website (24 Nov 2026). Browsers open a new tab only during the visitor's own
 * click, but the payment exists only once the server has answered, by which time the click no longer counts: every
 * booking ended on "the payment page was blocked". So the tab is opened at the click, with a short note, and sent to
 * Mollie when the answer comes. When the booking is not sent (an error, nothing to pay), the tab is closed again.
 * The partner portal does not use this: it sends its own tab to Mollie.
 *
 * A timeout stops the tab hanging forever on "Opening the payment page…": after OPEN_TIMEOUT_MS it shows a clear
 * failure message so the visitor can return to the booking and try again.
 */
let held: Window | null = null;
let failTimer: ReturnType<typeof setTimeout> | null = null;

const OPEN_TIMEOUT_MS = 12_000;
const DEFAULT_FAIL =
  "Could not open the payment page. Please return to your booking tab and try again.";

function clearFailTimer(): void {
  if (failTimer == null) return;
  clearTimeout(failTimer);
  failTimer = null;
}

function paintOpening(tab: Window, note: string): void {
  try {
    tab.document.title = note;
    tab.document.body.replaceChildren();
    const line = tab.document.createElement("p");
    line.textContent = note;
    line.setAttribute("style", "font-family:Georgia,serif;margin:48px;color:#0a1942;font-size:18px;max-width:32rem;line-height:1.5");
    tab.document.body.appendChild(line);
  } catch {
    // the note is a nicety; the tab itself is what matters
  }
}

function paintFail(tab: Window, message: string): void {
  try {
    tab.document.title = "Payment page";
    tab.document.body.replaceChildren();
    const wrap = tab.document.createElement("div");
    wrap.setAttribute("style", "font-family:Georgia,serif;margin:48px;color:#0a1942;max-width:32rem");
    const line = tab.document.createElement("p");
    line.textContent = message || DEFAULT_FAIL;
    line.setAttribute("style", "font-size:18px;line-height:1.5;margin:0 0 24px");
    const close = tab.document.createElement("button");
    close.type = "button";
    close.textContent = "Close this tab";
    close.setAttribute(
      "style",
      "cursor:pointer;font:inherit;font-size:14px;padding:10px 18px;border:1px solid #0a1942;background:#fff;color:#0a1942;border-radius:999px",
    );
    close.addEventListener("click", () => {
      try {
        tab.close();
      } catch {
        // already gone
      }
    });
    wrap.append(line, close);
    tab.document.body.appendChild(wrap);
  } catch {
    // Cross-origin or closed — nothing more we can write.
  }
}

function armFailTimer(failNote: string): void {
  clearFailTimer();
  failTimer = setTimeout(() => {
    failTimer = null;
    const tab = held;
    held = null;
    if (!tab || tab.closed) return;
    paintFail(tab, failNote || DEFAULT_FAIL);
  }, OPEN_TIMEOUT_MS);
}

/** Opens the tab now, during the click. Without a tab (the browser refused even this) the booking page's Pay now is the way. */
export function holdPayTab(note: string, failNote: string = DEFAULT_FAIL): void {
  dropPayTab();
  let tab: Window | null = null;
  try {
    tab = window.open("", "_blank");
  } catch {
    tab = null;
  }
  if (!tab) return;
  try {
    // Mollie's page must not be able to reach back into the booking
    tab.opener = null;
    // A new tab starts with a copy of this tab's session storage, which still holds the booking form at its last step:
    // opened from there, /book could restore it and send the booking again
    tab.sessionStorage.clear();
    paintOpening(tab, note);
  } catch {
    // the note is a nicety; the tab itself is what matters
  }
  held = tab;
  armFailTimer(failNote);
}

/** Sends the held tab to Mollie. False when there is no tab (refused, or closed by the visitor). */
export function sendPayTab(url: string): boolean {
  clearFailTimer();
  const tab = held;
  held = null;
  if (!tab || tab.closed) return false;
  try {
    tab.location.replace(url);
    return true;
  } catch {
    return false;
  }
}

/** Leaves the held tab open with an error instead of closing it (failed / timed-out open). */
export function failPayTab(message: string = DEFAULT_FAIL): void {
  clearFailTimer();
  const tab = held;
  held = null;
  if (!tab || tab.closed) return;
  paintFail(tab, message || DEFAULT_FAIL);
}

/** Closes the held tab: the booking was not sent, or there is nothing to pay now. */
export function dropPayTab(): void {
  clearFailTimer();
  const tab = held;
  held = null;
  try {
    tab?.close();
  } catch {
    // already gone
  }
}
