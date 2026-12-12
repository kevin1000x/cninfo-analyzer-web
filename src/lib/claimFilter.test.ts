import { describe, expect, it } from "vitest";
import { filterClaims } from "./claimFilter";

const claims = [
  { text: "毛利率 91.96%", verdict: "CONSISTENT" },
  { text: "毛 利 率 91.96％", verdict: "NOT_COVERED" },
  { text: "ROA  25.6%", verdict: "INCONSISTENT", reason: "其他毛利率", inherited: "毛利率" },
  { text: "其余 [.?* 是原文", verdict: "NOT_CHECKABLE" },
  { text: "毛利率 91.96%", verdict: "CONSISTENT" },
] as const;

describe("filterClaims", () => {
  it("counts by text first and only then applies the verdict filter", () => {
    const result = filterClaims(claims, " 毛利率９１．９６ % ", "CONSISTENT");
    expect(result.indices).toEqual([0, 4]);
    expect(result.total).toBe(3);
    expect(result.counts).toEqual({
      CONSISTENT: 2, INCONSISTENT: 0, NOT_COVERED: 1, NOT_CHECKABLE: 0, AMBIGUOUS_BASIS: 0,
    });
  });

  it("keeps repeated rows, never searches reasons, inherited text or evidence", () => {
    expect(filterClaims(claims, "毛利率", null).indices).toEqual([0, 1, 4]);
    expect(filterClaims(claims, "毛利率", "INCONSISTENT").indices).toEqual([]);
    expect(filterClaims(claims, "临时", null).total).toBe(0);
  });

  it("handles literal punctuation, Latin aliases and Unicode spaces", () => {
    expect(filterClaims(claims, "[.?*", null).indices).toEqual([3]);
    expect(filterClaims(claims, "ｒｏＡ\u008525", null).indices).toEqual([2]);
    expect(filterClaims(claims, "　\t", null).indices).toEqual([0, 1, 2, 3, 4]);
  });

  it("keeps original indices including page boundaries and never alters the claims", () => {
    const rows = Array.from({ length: 4000 }, (_, i) => i % 2 ? claims[4] : claims[2]);
    const original = [...rows];
    const { indices, total } = filterClaims(rows, "毛", null);
    expect(total).toBe(2000);
    expect(indices.slice(23, 25)).toEqual([47, 49]);
    expect(indices.at(-1)).toBe(3999);
    expect(rows).toEqual(original);
  });
});
