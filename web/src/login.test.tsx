// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Login } from "./pages/Login.js";
import * as api from "./api.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderPage(entry = "/login") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Login onAuthed={() => {}} />
    </MemoryRouter>
  );
}

describe("Login page — social sign-in", () => {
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
    // The normal email/password form is still there.
    expect(screen.getByLabelText(/email/i)).toBeTruthy();
  });

  it("shows the failure message when redirected back with ?social=error", async () => {
    vi.spyOn(api, "authProviders").mockResolvedValue({ google: true });

    renderPage("/login?social=error");

    await waitFor(() =>
      expect(screen.getByText(/google sign-in failed, please try again/i)).toBeTruthy()
    );
  });

  it("shows the unverified message when redirected back with ?social=unverified", async () => {
    vi.spyOn(api, "authProviders").mockResolvedValue({ google: true });

    renderPage("/login?social=unverified");

    await waitFor(() =>
      expect(screen.getByText(/your google email isn't verified/i)).toBeTruthy()
    );
  });
});
