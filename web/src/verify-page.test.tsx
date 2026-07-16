// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Verify } from "./pages/Verify.js";
import * as api from "./api.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CHECK_LABELS = [
  "Attestation genuine",
  "Auditor build match",
  "Key bound to TEE",
  "Signature valid",
  "PDF integrity",
];

function makeChecks(overrides: Partial<Record<string, "pass" | "fail" | "skipped">> = {}) {
  const ids = ["attestation", "measurement", "key-binding", "signature", "pdf-integrity"] as const;
  return ids.map((id, i) => ({
    id,
    label: CHECK_LABELS[i],
    status: overrides[id] ?? "pass",
    detail: `detail for ${id}`,
  }));
}

function selectFile(input: HTMLElement) {
  const file = new File(["zip-bytes"], "bundle.zip", { type: "application/zip" });
  fireEvent.change(input, { target: { files: [file] } });
}

describe("Verify page", () => {
  it("renders a verified result with all five checks", async () => {
    vi.spyOn(api, "verifyBundle").mockResolvedValue({
      verified: true,
      attested: true,
      checks: makeChecks(),
    });

    render(
      <MemoryRouter>
        <Verify />
      </MemoryRouter>
    );

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    selectFile(fileInput);

    fireEvent.click(screen.getByRole("button", { name: /verify report/i }));

    await waitFor(() => expect(screen.getByText("Verified")).toBeTruthy());
    expect(screen.getByText(/attested — produced in the expected tee/i)).toBeTruthy();
    for (const label of CHECK_LABELS) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it("renders a not-verified result with a failing check", async () => {
    vi.spyOn(api, "verifyBundle").mockResolvedValue({
      verified: false,
      attested: false,
      checks: makeChecks({ signature: "fail" }),
    });

    render(
      <MemoryRouter>
        <Verify />
      </MemoryRouter>
    );

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    selectFile(fileInput);

    fireEvent.click(screen.getByRole("button", { name: /verify report/i }));

    await waitFor(() => expect(screen.getByText("Not verified")).toBeTruthy());
    expect(screen.getByText(/tee attestation not checked/i)).toBeTruthy();
    for (const label of CHECK_LABELS) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });
});
