import { describe, it, expect } from "vitest";
import { renderPdf } from "./pdf.js";
import { renderReportHtml, type ReportData } from "./template.js";
import type { Finding } from "@auditor/shared";

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "F1",
    severity: "high",
    title: "SQL injection",
    location: "db.js:3",
    description: "user input concatenated into query",
    recommendation: "use parameterized queries",
    discoveredBy: "security-auditor",
    ...overrides,
  };
}

function makeReportData(overrides: Partial<ReportData> = {}): ReportData {
  return {
    auditId: 7,
    repo: "https://github.com/acme/widgets",
    commit: "abc1234",
    prompt: "audit for security issues",
    model: "claude",
    modelId: "claude-opus-4",
    auditorVersion: "0.1.0",
    agents: ["orchestrator", "security-auditor", "reconciler"],
    createdAt: "2026-07-15T12:00:00.000Z",
    findings: [
      makeFinding({ id: "F1", severity: "high", title: "SQL injection" }),
      makeFinding({ id: "F2", severity: "medium", title: "Missing rate limiting" }),
    ],
    ...overrides,
  };
}

describe("renderPdf", () => {
  it(
    "renders a real audit report to a valid PDF buffer",
    async () => {
      const html = renderReportHtml(makeReportData());
      const buf = await renderPdf(html);

      expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(buf.length).toBeGreaterThan(1000);
    },
    60_000,
  );

  it(
    "still renders a valid PDF when the HTML references an external image (offline guard)",
    async () => {
      const html = `<!doctype html>
<html>
<head><meta charset="utf-8"></head>
<body>
  <h1>External resource probe</h1>
  <img src="https://example.com/x.png" alt="should be blocked">
</body>
</html>`;
      const buf = await renderPdf(html);

      expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(buf.length).toBeGreaterThan(1000);
    },
    60_000,
  );
});
