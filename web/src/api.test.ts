import { describe, it, expect, vi, afterEach } from "vitest";
import { register, login, me } from "./api.js";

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
});
