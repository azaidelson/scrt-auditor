// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Dashboard } from "./pages/Dashboard.js";
import * as api from "./api.js";
import type { AuditSummary, PublicUser } from "./api.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const user: PublicUser = { id: 1, email: "dev@example.com", createdAt: "2026-01-01T00:00:00Z" };

function renderPage() {
  return render(
    <MemoryRouter>
      <Dashboard user={user} onLogout={() => {}} />
    </MemoryRouter>
  );
}

describe("Dashboard page", () => {
  it("lists audits with their repo and status badge", async () => {
    const audits: AuditSummary[] = [
      {
        id: 1,
        repo: "https://github.com/org/repo-one",
        model: "claude",
        status: "complete",
        createdAt: "2026-01-01T00:00:00Z",
        finishedAt: "2026-01-01T00:10:00Z",
      },
      {
        id: 2,
        repo: "https://github.com/org/repo-two",
        model: "claude",
        status: "running",
        createdAt: "2026-01-02T00:00:00Z",
      },
    ];
    vi.spyOn(api, "listAudits").mockResolvedValue(audits);

    renderPage();

    await waitFor(() => expect(screen.getByText("https://github.com/org/repo-one")).toBeTruthy());
    expect(screen.getByText("https://github.com/org/repo-two")).toBeTruthy();
    expect(screen.getByText("complete")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
  });

  it("shows an empty-state CTA when there are no audits", async () => {
    vi.spyOn(api, "listAudits").mockResolvedValue([]);

    renderPage();

    await waitFor(() => expect(screen.getByText(/no audits yet/i)).toBeTruthy());
    expect(screen.getAllByRole("button", { name: /new audit/i }).length).toBeGreaterThan(0);
  });
});
