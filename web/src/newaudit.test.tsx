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
  it("submits the form with a single enabled provider and navigates to the created audit", async () => {
    vi.spyOn(api, "createAudit").mockResolvedValue({ id: 42 });

    renderPage();

    fireEvent.change(screen.getByLabelText(/repository url/i), {
      target: { value: "https://github.com/org/repo" },
    });

    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));
    fireEvent.change(screen.getByLabelText(/claude api key/i), { target: { value: "sk-test-123" } });
    fireEvent.click(screen.getByRole("button", { name: /increase claude agents/i }));

    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() =>
      expect(api.createAudit).toHaveBeenCalledWith({
        repoUrl: "https://github.com/org/repo",
        prompt: expect.any(String),
        githubToken: undefined,
        providers: [{ backend: "claude", apiKey: "sk-test-123", agentCount: 2 }],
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

    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));
    fireEvent.change(screen.getByLabelText(/claude api key/i), { target: { value: "sk-test-123" } });

    fireEvent.click(screen.getByRole("button", { name: /private repo\?/i }));
    fireEvent.change(screen.getByLabelText(/github token/i), { target: { value: "ghp_abc" } });

    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() =>
      expect(api.createAudit).toHaveBeenCalledWith(expect.objectContaining({ githubToken: "ghp_abc" }))
    );
  });

  it("shows an inline error message when createAudit rejects", async () => {
    vi.spyOn(api, "createAudit").mockRejectedValue(new Error("providers.0.apiKey: invalid"));

    renderPage();

    fireEvent.change(screen.getByLabelText(/repository url/i), {
      target: { value: "https://github.com/org/repo" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));
    fireEvent.change(screen.getByLabelText(/claude api key/i), { target: { value: "sk-test-123" } });

    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() => expect(screen.getByText(/providers\.0\.apiKey/i)).toBeTruthy());
    expect(screen.queryByText("Audit detail page")).toBeNull();
  });

  it("shows an inline error and does not submit when no provider is enabled", async () => {
    vi.spyOn(api, "createAudit").mockResolvedValue({ id: 1 });

    renderPage();

    fireEvent.change(screen.getByLabelText(/repository url/i), {
      target: { value: "https://github.com/org/repo" },
    });

    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() => expect(screen.getByText(/enable at least one provider/i)).toBeTruthy());
    expect(api.createAudit).not.toHaveBeenCalled();
  });

  it("submits without a pasted key when a saved key exists for the enabled provider", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({
      keys: [{ backend: "claude", last4: "wxyz", updatedAt: "2026-01-01T00:00:00Z" }],
    });
    vi.spyOn(api, "createAudit").mockResolvedValue({ id: 9 });

    renderPage();

    fireEvent.change(screen.getByLabelText(/repository url/i), {
      target: { value: "https://github.com/org/repo" },
    });

    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));

    await waitFor(() => expect(screen.getByText(/using saved key/i)).toBeTruthy());
    expect(screen.queryByLabelText(/claude api key/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() =>
      expect(api.createAudit).toHaveBeenCalledWith({
        repoUrl: "https://github.com/org/repo",
        prompt: expect.any(String),
        githubToken: undefined,
        providers: [{ backend: "claude", agentCount: 1 }],
      })
    );
  });
});

describe("NewAudit — GitHub repo picker", () => {
  const repos = [
    {
      fullName: "octocat/alpha",
      private: false,
      cloneUrl: "https://github.com/octocat/alpha.git",
      defaultBranch: "main",
      updatedAt: "2026-01-01T00:00:00Z",
    },
    {
      fullName: "octocat/secret",
      private: true,
      cloneUrl: "https://github.com/octocat/secret.git",
      defaultBranch: "main",
      updatedAt: "2026-01-02T00:00:00Z",
    },
  ];

  it("filters the picker and sets repoUrl to the selected repo's cloneUrl", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({ keys: [] });
    vi.spyOn(api, "githubStatus").mockResolvedValue({ configured: true, connected: true, login: "octocat" });
    vi.spyOn(api, "githubRepos").mockResolvedValue({ repos, truncated: false });

    renderPage();

    await waitFor(() => expect(screen.getByRole("option", { name: /octocat\/alpha/i })).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/filter repositories/i), { target: { value: "secret" } });

    await waitFor(() => expect(screen.queryByRole("option", { name: /octocat\/alpha/i })).toBeNull());

    fireEvent.click(screen.getByRole("option", { name: /octocat\/secret/i }));

    const urlInput = screen.getByLabelText(/repository url/i) as HTMLInputElement;
    expect(urlInput.value).toBe("https://github.com/octocat/secret.git");
  });

  it("falls back to manual URL entry with a reconnect hint when repos need reauth", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({ keys: [] });
    vi.spyOn(api, "githubStatus").mockResolvedValue({ configured: true, connected: true, login: "octocat" });
    vi.spyOn(api, "githubRepos").mockRejectedValue(
      new api.ApiError("github_reauth_required", 409, "github_reauth_required")
    );
    vi.spyOn(api, "createAudit").mockResolvedValue({ id: 55 });

    renderPage();

    await waitFor(() => expect(screen.getByText(/reconnect in settings/i)).toBeTruthy());

    fireEvent.change(screen.getByLabelText(/repository url/i), {
      target: { value: "https://github.com/org/repo" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /^claude$/i }));
    fireEvent.change(screen.getByLabelText(/claude api key/i), { target: { value: "sk-test-123" } });
    fireEvent.click(screen.getByRole("button", { name: /start audit/i }));

    await waitFor(() =>
      expect(api.createAudit).toHaveBeenCalledWith(
        expect.objectContaining({ repoUrl: "https://github.com/org/repo" })
      )
    );
  });
});
