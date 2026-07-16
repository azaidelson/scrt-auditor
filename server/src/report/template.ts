import type { Finding, ModelBackend } from "@auditor/shared";
import { SEVERITIES } from "@auditor/shared";

export interface ReportData {
  auditId: number;
  repo: string;
  commit: string;
  prompt: string;
  model: ModelBackend;
  modelId: string;
  auditorVersion: string;
  agents: string[];
  createdAt: string;
  findings: Finding[];
}

/**
 * Escapes a value for safe interpolation into HTML text/attribute context.
 * Non-string input is coerced via String(). Order matters: `&` MUST be
 * escaped first, otherwise the entities produced for the other characters
 * would themselves be re-escaped.
 */
export function escapeHtml(s: string): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Honest trust-boundary statement for the selected model backend (spec §2.2).
 * The TEE always attests the auditor pipeline produced the report; whether
 * *inference* itself was confidential depends on where the model ran.
 */
export function trustStatement(model: ModelBackend): string {
  switch (model) {
    case "secretai":
      return (
        "Inference ran on SecretAI inside a confidential VM (TEE). Note: this auditor " +
        "does not itself verify SecretAI's attestation, and code/prompt cross a network " +
        "hop to the SecretAI endpoint, so this tier's inference confidentiality is trusted " +
        "by configuration, not attested by this report."
      );
    case "claude":
      return (
        "Inference ran on Anthropic's servers, outside this TEE — the code and prompt " +
        "left the confidential boundary to reach the API. This report attests that the " +
        "SCRT Auditor pipeline produced it, but the model's reasoning was not confidential."
      );
    case "openai":
      return (
        "Inference ran on OpenAI's servers, outside this TEE — the code and prompt left " +
        "the confidential boundary to reach the API. This report attests that the SCRT " +
        "Auditor pipeline produced it, but the model's reasoning was not confidential."
      );
  }
}

const SEVERITY_COLORS: Record<string, string> = {
  critical: "#7f1d1d",
  high: "#b91c1c",
  medium: "#b45309",
  low: "#1d4ed8",
  info: "#374151",
};

function renderSeveritySummary(findings: Finding[]): string {
  const counts = new Map<string, number>();
  for (const sev of SEVERITIES) counts.set(sev, 0);
  for (const f of findings) counts.set(f.severity, (counts.get(f.severity) ?? 0) + 1);

  const rows = SEVERITIES.map((sev) => {
    const count = counts.get(sev) ?? 0;
    const color = SEVERITY_COLORS[sev] ?? "#374151";
    return `<tr>
        <td><span class="badge" style="background:${color}">${escapeHtml(sev)}</span></td>
        <td class="count">${count}</td>
      </tr>`;
  }).join("\n");

  return `<table class="summary-table">
    <thead><tr><th>Severity</th><th>Count</th></tr></thead>
    <tbody>
      ${rows}
    </tbody>
  </table>`;
}

function renderFinding(f: Finding): string {
  const color = SEVERITY_COLORS[f.severity] ?? "#374151";
  return `<article class="finding">
    <header class="finding-header">
      <span class="badge" style="background:${color}">${escapeHtml(f.severity)}</span>
      <h3>${escapeHtml(f.title)}</h3>
    </header>
    <dl>
      <dt>Location</dt>
      <dd>${escapeHtml(f.location)}</dd>
      <dt>Description</dt>
      <dd>${escapeHtml(f.description)}</dd>
      <dt>Recommendation</dt>
      <dd>${escapeHtml(f.recommendation)}</dd>
      <dt>Discovered by</dt>
      <dd>${escapeHtml(f.discoveredBy)}</dd>
    </dl>
  </article>`;
}

export function renderReportHtml(data: ReportData): string {
  const agentsList = data.agents
    .map((agent) => `<li>${escapeHtml(agent)}</li>`)
    .join("\n");

  const findingsHtml = data.findings.map(renderFinding).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>SCRT Auditor — Audit Report</title>
<style>
  @page { size: A4; margin: 20mm 16mm; }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, "Segoe UI", Helvetica, Arial, sans-serif;
    color: #111827;
    background: #ffffff;
    line-height: 1.5;
    margin: 0;
    padding: 0;
  }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 24px 0 8px; border-bottom: 1px solid #e5e7eb; padding-bottom: 4px; }
  h3 { font-size: 14px; margin: 0; }
  .meta-table, .summary-table {
    border-collapse: collapse;
    width: 100%;
    margin: 8px 0 16px;
  }
  .meta-table td, .meta-table th, .summary-table td, .summary-table th {
    border: 1px solid #e5e7eb;
    padding: 6px 10px;
    text-align: left;
    font-size: 12px;
  }
  .meta-table th { width: 160px; background: #f9fafb; }
  .summary-table th { background: #f9fafb; }
  .summary-table .count { text-align: right; font-weight: 600; }
  .trust-statement {
    font-size: 12px;
    background: #f3f4f6;
    border-left: 3px solid #6b7280;
    padding: 10px 12px;
    margin: 8px 0 16px;
  }
  .prompt {
    font-size: 12px;
    background: #f9fafb;
    border: 1px solid #e5e7eb;
    border-radius: 4px;
    padding: 10px 12px;
    margin: 8px 0 16px;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .agents-list { font-size: 12px; margin: 0 0 16px; padding-left: 20px; }
  .badge {
    display: inline-block;
    color: #ffffff;
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    padding: 2px 8px;
    border-radius: 3px;
  }
  .finding {
    border: 1px solid #e5e7eb;
    border-radius: 4px;
    padding: 12px 14px;
    margin: 0 0 12px;
    page-break-inside: avoid;
  }
  .finding-header {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }
  .finding dl { margin: 0; font-size: 12px; }
  .finding dt { font-weight: 600; color: #4b5563; margin-top: 6px; }
  .finding dd { margin: 2px 0 0; white-space: pre-wrap; word-break: break-word; }
</style>
</head>
<body>
  <h1>SCRT Auditor — Audit Report</h1>

  <h2>Metadata</h2>
  <table class="meta-table">
    <tr><th>Audit ID</th><td>${data.auditId}</td></tr>
    <tr><th>Repository</th><td>${escapeHtml(data.repo)}</td></tr>
    <tr><th>Commit</th><td>${escapeHtml(data.commit)}</td></tr>
    <tr><th>Model</th><td>${escapeHtml(data.model)} (${escapeHtml(data.modelId)})</td></tr>
    <tr><th>Created at</th><td>${escapeHtml(data.createdAt)}</td></tr>
    <tr><th>Auditor version</th><td>${escapeHtml(data.auditorVersion)}</td></tr>
  </table>

  <h2>Trust boundary</h2>
  <p class="trust-statement">${escapeHtml(trustStatement(data.model))}</p>

  <h2>Audit Prompt</h2>
  <p class="prompt">${escapeHtml(data.prompt)}</p>

  <h2>Models / agents used</h2>
  <ul class="agents-list">
    ${agentsList}
  </ul>

  <h2>Severity summary</h2>
  ${renderSeveritySummary(data.findings)}

  <h2>Findings</h2>
  ${findingsHtml}
</body>
</html>`;
}
