import { describe, expect, it } from "vitest";

describe("test harness", () => {
  it("runs with a DOM available", () => {
    const element = document.createElement("div");
    element.textContent = "ok";
    expect(element.textContent).toBe("ok");
  });
});
