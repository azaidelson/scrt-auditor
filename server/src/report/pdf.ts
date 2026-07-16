import puppeteer, { type HTTPRequest } from "puppeteer";

/**
 * Renders self-contained report HTML (see template.ts) to a PDF Buffer using a
 * headless, offline, JavaScript-disabled Chromium instance (spec §5.4).
 *
 * Hardening:
 *  - JavaScript execution is disabled on the page, so the HTML can carry no
 *    behavior even if the CSP were somehow bypassed.
 *  - Request interception only allows the initial document load and
 *    `data:`/`about:` URLs (needed for `page.setContent`); every network
 *    request (http/https/file/etc.) is aborted, so the render cannot exfiltrate
 *    data or pull in remote content.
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
      const resourceType = request.resourceType();
      const url = request.url();
      const isAllowedScheme = url.startsWith("data:") || url.startsWith("about:");

      if (resourceType === "document" || isAllowedScheme) {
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
