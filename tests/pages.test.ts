import { describe, it, expect } from "vitest";
import { parseRange } from "../src/core/pages";

describe("parseRange", () => {
  it("Einzelseiten und Bereiche", () => {
    expect(parseRange("1-3, 5", 10)).toEqual([0, 1, 2, 4]);
    expect(parseRange("8-", 10)).toEqual([7, 8, 9]);
    expect(parseRange("-2", 10)).toEqual([0, 1]);
  });
  it("ungültige Angaben", () => {
    expect(parseRange("0", 5)).toBeNull();
    expect(parseRange("4-2", 5)).toBeNull();
    expect(parseRange("abc", 5)).toBeNull();
    expect(parseRange("7", 5)).toBeNull();
  });
});
