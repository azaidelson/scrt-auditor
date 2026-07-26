// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { AuditDetail } from "./pages/AuditDetail.js";
import * as api from "./api.js";
import type { AuditDetail as AuditDetailData, Finding, PublicUser } from "./api.js";

// jsdom does not implement EventSource; AuditDetail only opens one for
// queued/running audits, but stub it so the module never throws if it does.
class FakeEventSource {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(public url: string) {}
}

beforeEach(() => {
  (globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const user: PublicUser = { id: 1, email: "dev@example.com", createdAt: "2026-01-01T00:00:00Z" };

const completeAudit: AuditDetailData = {
  id: 5,
  repo: "https://github.com/org/repo",
  model: "claude",
  status: "complete",
  createdAt: "2026-01-01T00:00:00Z",
  finishedAt: "2026-01-01T00:10:00Z",
  commitHash: "abcdef1234567890",
  hasProof: true,
};

const runningAudit: AuditDetailData = {
  id: 5,
  repo: "https://github.com/org/repo",
  model: "claude",
  status: "running",
  createdAt: "2026-01-01T00:00:00Z",
};

const cancelledAudit: AuditDetailData = {
  id: 5,
  repo: "https://github.com/org/repo",
  model: "claude",
  status: "cancelled",
  createdAt: "2026-01-01T00:00:00Z",
  finishedAt: "2026-01-01T00:05:00Z",
};

const finding: Finding = {
  id: "f1",
  severity: "high",
  title: "Hardcoded credential",
  location: "src/config.ts:12",
  description: "A credential is committed to source.",
  recommendation: "Move it to a secret store.",
  discoveredBy: "claude",
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/audits/5"]}>
      <Routes>
        <Route path="/audits/:id" element={<AuditDetail user={user} onLogout={() => {}} />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("AuditDetail page", () => {
  it("renders findings and download buttons for a complete audit", async () => {
    vi.spyOn(api, "getAudit").mockResolvedValue(completeAudit);
    vi.spyOn(api, "getFindings").mockResolvedValue({ findings: [finding] });
    vi.spyOn(api, "getAuditLog").mockResolvedValue({ events: [] });

    renderPage();

    await waitFor(() => expect(screen.getByText("Hardcoded credential")).toBeTruthy());
    expect(screen.getByText(/download pdf report/i)).toBeTruthy();
    expect(screen.getByText(/download signed proof/i)).toBeTruthy();
  });

  it("replays the persisted log on load and shows a Cancel button while running", async () => {
    vi.spyOn(api, "getAudit").mockResolvedValue(runningAudit);
    vi.spyOn(api, "getAuditLog").mockResolvedValue({
      events: [
        { seq: 1, ts: "2026-01-01T00:00:01.000Z", phase: "clone", message: "Cloning repository…" },
        { seq: 2, ts: "2026-01-01T00:00:05.000Z", phase: "provider:claude", message: "Claude agents starting…" },
      ],
    });

    renderPage();

    await waitFor(() => expect(screen.getByText("Cloning repository…")).toBeTruthy());
    expect(screen.getByText("Claude agents starting…")).toBeTruthy();
    expect(screen.getByRole("button", { name: /cancel audit/i })).toBeTruthy();
  });

  it("shows a cancelled state instead of findings when the audit was cancelled", async () => {
    vi.spyOn(api, "getAudit").mockResolvedValue(cancelledAudit);
    vi.spyOn(api, "getAuditLog").mockResolvedValue({ events: [] });

    renderPage();

    await waitFor(() => expect(screen.getByText(/audit cancelled/i)).toBeTruthy());
    expect(screen.queryByRole("button", { name: /cancel audit/i })).toBeNull();
    expect(screen.queryByText(/download pdf report/i)).toBeNull();
  });
});
