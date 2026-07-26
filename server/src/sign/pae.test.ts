import { describe, it, expect } from "vitest";
import { preAuthEncoding } from "./pae.js";

describe("preAuthEncoding", () => {
  it("matches the DSSE reference construction for a simple payload", () => {
    const pae = preAuthEncoding("http://example.com/HelloWorld", Buffer.from("hello world"));
    expect(pae.toString("utf8")).toBe("DSSEv1 29 http://example.com/HelloWorld 11 hello world");
  });

  it("uses byte length (not char length) for non-ASCII payloads", () => {
    const payload = Buffer.from("héllo", "utf8"); // 6 bytes, 5 chars
    const pae = preAuthEncoding("t", payload);
    expect(pae.toString("utf8")).toBe(`DSSEv1 1 t 6 héllo`);
  });

  it("handles a payload longer than 9 bytes (multi-digit LEN)", () => {
    const payload = Buffer.from("0123456789"); // 10 bytes
    const pae = preAuthEncoding("t", payload);
    expect(pae.toString("utf8")).toBe("DSSEv1 1 t 10 0123456789");
  });

  it("handles an empty payload", () => {
    const pae = preAuthEncoding("t", Buffer.alloc(0));
    expect(pae.toString("utf8")).toBe("DSSEv1 1 t 0 ");
  });
});
