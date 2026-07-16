import { describe, it, expect, vi, afterEach } from "vitest";
import { register, login, me, verifyBundle } from "./api.js";

afterEach(() => vi.restoreAllMocks());

describe("api client", () => {
  it("register posts to /api/register with credentials included", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ id: 1, email: "user@example.com" }), { status: 201 }));
    const user = await register("user@example.com", "hunter2!!");
    expect(user).toMatchObject({ id: 1, email: "user@example.com" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/register");
    expect((init as RequestInit).credentials).toBe("include");
  });

  it("me returns null on 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 401 }));
    expect(await me()).toBeNull();
  });

  it("login throws on 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "invalid email or password" }), { status: 401 })
    );
    await expect(login("user@example.com", "nope")).rejects.toThrow(/invalid/i);
  });

  it("verifyBundle posts the raw bundle body to /api/verify and returns the result", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ verified: true, attested: false, checks: [] }), { status: 200 })
      );
    const result = await verifyBundle(new Blob(["x"]));
    expect(result).toMatchObject({ verified: true, attested: false, checks: [] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/verify");
    expect((init as RequestInit).method).toBe("POST");
  });
});
