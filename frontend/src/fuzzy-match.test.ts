import { describe, expect, it } from "vitest";

import { matchTerm, parseQuery } from "./fuzzy-match";

describe("parseQuery", () => {
  it("splits on any whitespace and drops empty terms", () => {
    expect(parseQuery("  sre \t loki  ")).toEqual(["sre", "loki"]);
    expect(parseQuery("   ")).toEqual([]);
  });
});

describe("matchTerm", () => {
  it("matches a substring and returns its indexes", () => {
    expect(matchTerm("PR-Review", "review")).toEqual([3, 4, 5, 6, 7, 8]);
  });

  it("prefers a substring at a word start", () => {
    expect(matchTerm("Blog Logs", "log")).toEqual([5, 6, 7]);
  });

  it("ignores case for a lower-case term", () => {
    expect(matchTerm("QEMU Tests", "qemu")).toEqual([0, 1, 2, 3]);
  });

  it("is case-sensitive for a term with an upper-case letter", () => {
    expect(matchTerm("qemu tests", "QEMU")).toBeNull();
    expect(matchTerm("QEMU tests", "QEMU")).toEqual([0, 1, 2, 3]);
  });

  it("accepts a compact subsequence with a small gap", () => {
    // "labgrd" skips the "i" of "Labgrid".
    expect(matchTerm("Labgrid Testinfrastruktur", "labgrd")).toEqual([0, 1, 2, 3, 4, 6]);
  });

  it("accepts a subsequence whose jumps land on word starts", () => {
    expect(matchTerm("Labgrid Boot Tests", "lbt")).toEqual([0, 8, 13]);
    expect(matchTerm("TestDataHub", "tdh")).toEqual([0, 4, 8]);
  });

  it("rejects letters scattered inside words", () => {
    // Every letter occurs in order, but far apart and in the middle of words.
    expect(matchTerm("Logbuch Trockenlauf Dienstag", "loki")).toBeNull();
    expect(matchTerm("Testsets abschließen", "ssh")).toBeNull();
  });

  it("returns null when the letters are missing or out of order", () => {
    expect(matchTerm("Labgrid", "lagbrid")).toBeNull();
    expect(matchTerm("Labgrid", "x")).toBeNull();
  });

  it("keeps indexes valid when lower-casing changes the text length", () => {
    const text = "İstanbul Review";
    const positions = matchTerm(text, "review");
    expect(positions?.map((index) => text[index]).join("")).toBe("Review");
  });

  it("matches an empty term with no indexes", () => {
    expect(matchTerm("anything", "")).toEqual([]);
  });
});
