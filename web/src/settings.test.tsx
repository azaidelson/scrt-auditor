// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Settings } from "./pages/Settings.js";
import * as api from "./api.js";
import type { PublicUser } from "./api.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const user: PublicUser = { id: 1, email: "dev@example.com", createdAt: "2026-01-01T00:00:00Z" };

function renderPage(entry = "/settings") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Settings user={user} onLogout={() => {}} />
    </MemoryRouter>
  );
}

describe("Settings page", () => {
  it("shows a saved key's last4 and Remove button, and a Save control for an unsaved provider", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({
      keys: [{ backend: "claude", last4: "wxyz", updatedAt: "2026-01-01T00:00:00Z" }],
    });

    renderPage();

    await waitFor(() => expect(screen.getByText(/wxyz/)).toBeTruthy());
    expect(screen.getByRole("button", { name: /remove/i })).toBeTruthy();

    // OpenAI has no saved key: a Save control (button) should be present for it too.
    expect(screen.getAllByRole("button", { name: /^save$/i }).length).toBeGreaterThan(0);
  });

  it("calls saveKey when Save is clicked with a pasted key", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({ keys: [] });
    vi.spyOn(api, "saveKey").mockResolvedValue({ backend: "openai", last4: "ab12" });

    renderPage();

    await waitFor(() => expect(screen.getAllByLabelText(/openai api key/i).length).toBeGreaterThan(0));

    fireEvent.change(screen.getByLabelText(/openai api key/i), { target: { value: "sk-openai-test" } });
    const saveButtons = screen.getAllByRole("button", { name: /^save$/i });
    fireEvent.click(saveButtons[1]);

    await waitFor(() => expect(api.saveKey).toHaveBeenCalledWith("openai", "sk-openai-test"));
  });
});

describe("Settings — GitHub section", () => {
  it("hides the GitHub section when the feature is not configured", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({ keys: [] });
    vi.spyOn(api, "githubStatus").mockResolvedValue({ configured: false, connected: false });

    renderPage();

    await waitFor(() => expect(api.githubStatus).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: /^github$/i })).toBeNull()
    );
    expect(screen.queryByRole("button", { name: /connect github/i })).toBeNull();
  });

  it("shows a Connect button when configured but not connected", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({ keys: [] });
    vi.spyOn(api, "githubStatus").mockResolvedValue({ configured: true, connected: false });

    renderPage();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /connect github/i })).toBeTruthy()
    );
  });

  it("shows @login + Disconnect when connected, and disconnecting returns to the connect state", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({ keys: [] });
    vi.spyOn(api, "githubStatus")
      .mockResolvedValueOnce({ configured: true, connected: true, login: "octocat", scope: "repo" })
      .mockResolvedValueOnce({ configured: true, connected: false });
    const disconnect = vi.spyOn(api, "disconnectGithub").mockResolvedValue(undefined);

    renderPage();

    await waitFor(() => expect(screen.getByText(/connected as @octocat/i)).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /disconnect/i }));

    await waitFor(() => expect(disconnect).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /connect github/i })).toBeTruthy()
    );
  });

  it("shows the success message when redirected back with ?github=connected", async () => {
    vi.spyOn(api, "listKeys").mockResolvedValue({ keys: [] });
    vi.spyOn(api, "githubStatus").mockResolvedValue({ configured: true, connected: false });

    renderPage("/settings?github=connected");

    await waitFor(() => expect(screen.getByText(/github connected/i)).toBeTruthy());
  });
});
