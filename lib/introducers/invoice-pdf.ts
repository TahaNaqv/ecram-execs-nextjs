import "server-only";

/** Renders the filled self-billing HTML to a one-page A4 PDF with the installed Chrome or Playwright Chromium. */
export async function htmlToPdf(html: string): Promise<Uint8Array> {
  const playwright = await import("playwright").catch(() => null);
  if (!playwright) throw new Error("Playwright is not available to render the self-billing invoice.");
  const browser = await playwright.chromium.launch({
    headless: true,
    channel: process.env.PLAYWRIGHT_CHROME_CHANNEL || "chrome",
  }).catch(async () => playwright.chromium.launch({ headless: true }));
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: "networkidle" });
    const pdf = await page.pdf({ format: "A4", printBackground: true, margin: { top: "0", right: "0", bottom: "0", left: "0" } });
    return new Uint8Array(pdf);
  } finally {
    await browser.close();
  }
}
