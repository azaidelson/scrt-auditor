import puppeteer, { type HTTPRequest } from "puppeteer";

/**
 * Renders self-contained report HTML (see template.ts) to a PDF Buffer using a
 * headless, offline, JavaScript-disabled Chromium instance (spec §5.4).
 *
 * Hardening:
 *  - JavaScript execution is disabled on the page, so the HTML can carry no
 *    behavior even if the CSP were somehow bypassed.
 *  - Request interception allows a request through only when its URL scheme
 *    is `data:` or `about:` (all `page.setContent` needs); every other
 *    request — including cross-origin document/iframe navigations, not just
 *    subresources like http/https/file images — is aborted, so the render
 *    cannot exfiltrate data or pull in remote content. `page.setContent`
 *    itself does not generate an interceptable network request, so this
 *    does not affect normal report rendering.
 *
 * A fresh browser is launched per call. This worker runs audits at
 * concurrency 1, so reusing a shared browser instance across renders is not
 * required and launching per-render keeps the lifecycle simple.
 */
export async function renderPdf(html: string): Promise<Buffer> {
  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });

  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);

    await page.setRequestInterception(true);
    page.on("request", (request: HTTPRequest) => {
      const url = request.url();
      const isAllowedScheme = url.startsWith("data:") || url.startsWith("about:");

      if (isAllowedScheme) {
        void request.continue();
      } else {
        void request.abort();
      }
    });

    await page.setContent(html, { waitUntil: "load" });

    const pdf = await page.pdf({
      format: "A4",
      printBackground: true,
      margin: { top: "12mm", bottom: "12mm", left: "12mm", right: "12mm" },
    });

    await page.close();
    return Buffer.from(pdf);
  } finally {
    await browser.close();
  }
}
