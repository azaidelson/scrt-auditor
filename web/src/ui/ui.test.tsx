// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Badge } from "./Badge.js";
import { Button } from "./Button.js";

afterEach(() => cleanup());

describe("ui primitives", () => {
  it("Badge renders the status as its label", () => {
    render(<Badge status="complete" />);
    expect(screen.getByText("complete")).toBeTruthy();
  });

  it("Button with loading is disabled", () => {
    render(<Button loading>Submit</Button>);
    const button = screen.getByRole("button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
