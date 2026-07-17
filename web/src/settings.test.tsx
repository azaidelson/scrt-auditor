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

function renderPage() {
  return render(
    <MemoryRouter>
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
