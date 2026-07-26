// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Register } from "./pages/Register.js";
import * as api from "./api.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/register"]}>
      <Register onAuthed={() => {}} />
    </MemoryRouter>
  );
}

describe("Register page — social sign-in", () => {
  it("renders the Continue with Google control when google is configured", async () => {
    vi.spyOn(api, "authProviders").mockResolvedValue({ google: true });

    renderPage();

    const link = await screen.findByRole("link", { name: /continue with google/i });
    expect(link.getAttribute("href")).toBe("/api/auth/google");
  });

  it("does NOT render the Google control when google is not configured", async () => {
    vi.spyOn(api, "authProviders").mockResolvedValue({ google: false });

    renderPage();

    await waitFor(() => expect(api.authProviders).toHaveBeenCalled());
    expect(screen.queryByRole("link", { name: /continue with google/i })).toBeNull();
  });
});
