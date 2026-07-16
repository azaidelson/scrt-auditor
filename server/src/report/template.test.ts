import { describe, it, expect } from "vitest";
import { escapeHtml, renderReportHtml, trustStatement, type ReportData } from "./template.js";
import type { Finding } from "@auditor/shared";

describe("escapeHtml", () => {
  it("escapes &, <, >, \", ' in a hostile string", () => {
    const input = `<script>alert('x')&"</script>`;
    const out = escapeHtml(input);
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;");
    expect(out).toContain("&gt;");
    expect(out).toContain("&amp;");
    expect(out).toContain("&quot;");
    expect(out).toContain("&#39;");
  });

  it("coerces non-string input via String()", () => {
    expect(escapeHtml(42 as unknown as string)).toBe("42");
  });
});

describe("trustStatement", () => {
  it("returns distinct text mentioning SecretAI for secretai", () => {
    const s = trustStatement("secretai");
    expect(s).toContain("SecretAI");
    expect(s).toContain("TEE");
  });

  it("returns distinct text mentioning Anthropic for claude", () => {
    const s = trustStatement("claude");
    expect(s).toContain("Anthropic");
  });

  it("returns distinct text mentioning OpenAI for openai", () => {
    const s = trustStatement("openai");
    expect(s).toContain("OpenAI");
  });

  it("all three statements are distinct", () => {
    const a = trustStatement("secretai");
    const b = trustStatement("claude");
    const c = trustStatement("openai");
    expect(new Set([a, b, c]).size).toBe(3);
  });
});

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "F1",
    severity: "high",
    title: "SQLi",
    location: "db.js:3",
    description: "concat",
    recommendation: "parameterize",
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
    findings: [makeFinding()],
    ...overrides,
  };
}

describe("renderReportHtml", () => {
  it("escapes a hostile finding title/description and does not leak raw script/img tags", () => {
    const data = makeReportData({
      findings: [
        makeFinding({
          title: "<img src=x onerror=alert(1)>",
          description: "</style><script>alert(2)</script>",
        }),
      ],
    });
    const html = renderReportHtml(data);
    expect(html).not.toContain("<img src=x onerror");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;script&gt;alert(2)&lt;/script&gt;");
    // zero raw <script tags anywhere in the document
    expect(html).not.toContain("<script");
  });

  it("includes repo, commit, modelId, agents, trust statement, severity summary, and finding titles", () => {
    const data = makeReportData({
      repo: "https://github.com/acme/widgets",
      commit: "deadbee",
      model: "secretai",
      modelId: "gpt-oss:120b",
      agents: ["orchestrator", "security-auditor", "perf-auditor", "reconciler"],
      findings: [
        makeFinding({ id: "F1", severity: "high", title: "Finding A" }),
        makeFinding({ id: "F2", severity: "high", title: "Finding B" }),
        makeFinding({ id: "F3", severity: "low", title: "Finding C" }),
      ],
    });
    const html = renderReportHtml(data);

    expect(html).toContain("https://github.com/acme/widgets");
    expect(html).toContain("deadbee");
    expect(html).toContain("gpt-oss:120b");
    for (const agent of data.agents) {
      expect(html).toContain(agent);
    }
    expect(html).toContain("SecretAI");
    expect(html).toContain("Finding A");
    expect(html).toContain("Finding B");
    expect(html).toContain("Finding C");

    // severity summary: 2 high + 1 low
    const summaryMatch = html.match(/high[^\d]{0,40}(\d+)/i);
    expect(summaryMatch).not.toBeNull();
    expect(summaryMatch![1]).toBe("2");
  });

  it("includes the CSP meta tag and contains zero <script tags", () => {
    const html = renderReportHtml(makeReportData());
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toContain("<script");
  });

  it("is a complete self-contained document with doctype and charset meta", () => {
    const html = renderReportHtml(makeReportData());
    expect(html.trim().toLowerCase().startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain('<meta charset="utf-8">');
  });

  it("renders the audit prompt, escaped, somewhere between the metadata/trust block and the findings", () => {
    const distinctivePrompt = "Check for <script>hostile & unsafe\"</script> deserialization bugs, please.";
    const data = makeReportData({ prompt: distinctivePrompt });
    const html = renderReportHtml(data);

    expect(html).toContain("Audit Prompt");
    expect(html).toContain(
      "Check for &lt;script&gt;hostile &amp; unsafe&quot;&lt;/script&gt; deserialization bugs, please."
    );
    expect(html).not.toContain(distinctivePrompt);
    expect(html).not.toContain("<script>hostile");

    const trustIdx = html.indexOf("Trust boundary");
    const promptIdx = html.indexOf("Audit Prompt");
    const findingsIdx = html.indexOf("<h2>Findings</h2>");
    expect(trustIdx).toBeGreaterThan(-1);
    expect(promptIdx).toBeGreaterThan(trustIdx);
    expect(findingsIdx).toBeGreaterThan(promptIdx);
  });

  it("renders the auditor version in the metadata block", () => {
    const html = renderReportHtml(makeReportData({ auditorVersion: "0.1.0" }));
    expect(html).toContain("Auditor version");
    expect(html).toContain("0.1.0");
  });
});
