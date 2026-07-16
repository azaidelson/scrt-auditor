// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { NewAudit } from "./pages/NewAudit.js";
import * as api from "./api.js";
import type { PublicUser } from "./api.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const user: PublicUser = { id: 1, email: "dev@example.com", createdAt: "2026-01-01T00:00:00Z" };

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/audits/new"]}>
      <Routes>
        <Route path="/audits/new" element={<NewAudit user={user} onLogout={() => {}} />} />
        <Route path="/audits/:id" element={<div>Audit detail page</div>} />
      </Routes>
    </MemoryRouter>
  );
}

describe("NewAudit page", () => {
  it("submits the form and navigates to the created audit", async () => {
    vi.spyOn(api, "createAudit").mockResolvedValue({ id: 42 });

    renderPage();

    fireEvent.change(screen.getByLabelText(/repository url/i), {
      target: { value: "https://github.com/org/repo" },
    });
    fireEvent.change(screen.getByLabelText(/api key/i), { target: { value: "sk-test-123" } });
    fireEvent.change(screen.getByLabelText(/^prompt$/i), { target: { value: "Custom prompt" } });

    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() =>
      expect(api.createAudit).toHaveBeenCalledWith({
        repoUrl: "https://github.com/org/repo",
        model: "claude",
        apiKey: "sk-test-123",
        prompt: "Custom prompt",
        githubToken: undefined,
      })
    );

    await waitFor(() => expect(screen.getByText("Audit detail page")).toBeTruthy());
  });

  it("includes the github token only when the private-repo toggle is open", async () => {
    vi.spyOn(api, "createAudit").mockResolvedValue({ id: 7 });

    renderPage();

    fireEvent.change(screen.getByLabelText(/repository url/i), {
      target: { value: "https://github.com/org/private-repo" },
    });
    fireEvent.change(screen.getByLabelText(/api key/i), { target: { value: "sk-test-123" } });

    fireEvent.click(screen.getByRole("button", { name: /private repo\?/i }));
    fireEvent.change(screen.getByLabelText(/github token/i), { target: { value: "ghp_abc" } });

    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() =>
      expect(api.createAudit).toHaveBeenCalledWith(
        expect.objectContaining({ githubToken: "ghp_abc" })
      )
    );
  });

  it("shows an inline error message when createAudit rejects", async () => {
    vi.spyOn(api, "createAudit").mockRejectedValue(
      new Error("Only the 'claude' backend is supported in this version; OpenAI and SecretAI are coming soon.")
    );

    renderPage();

    fireEvent.change(screen.getByLabelText(/repository url/i), {
      target: { value: "https://github.com/org/repo" },
    });
    fireEvent.change(screen.getByLabelText(/api key/i), { target: { value: "sk-test-123" } });

    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() => expect(screen.getByText(/only the 'claude' backend is supported/i)).toBeTruthy());
    expect(screen.queryByText("Audit detail page")).toBeNull();
  });
});
