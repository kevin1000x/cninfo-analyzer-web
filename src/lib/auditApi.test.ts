import { describe, expect, it } from "vitest";
import { byCompany, type CoverageRow } from "./auditApi";

function row(p: Partial<CoverageRow>): CoverageRow {
  return {
    nature: "synthetic",
    fixture_id: "f",
    stock_code: "900001",
    fiscal_year: 2023,
    short_name: "",
    ...p,
  };
}

describe("byCompany", () => {
  it("groups a company's years into one entry", () => {
    const out = byCompany([
      row({
        nature: "real",
        stock_code: "600519",
        fiscal_year: 2023,
        short_name: "贵州茅台",
      }),
      row({
        nature: "real",
        stock_code: "600519",
        fiscal_year: 2022,
        short_name: "贵州茅台",
      }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].years).toEqual([2022, 2023]);
    expect(out[0].short_name).toBe("贵州茅台");
  });

  it("never merges a real company with a synthetic one that shares its code", () => {
    // What going red looks like: a fixture using a code that a real company
    // also uses gets folded into the real entry, and the page then shows made-up
    // numbers under a real company's name. Presenting synthetic data as real is
    // worse than the data being wrong — it is the one mistake this product
    // cannot afford.
    const out = byCompany([
      row({ nature: "real", stock_code: "600519", short_name: "贵州茅台" }),
      row({ nature: "synthetic", stock_code: "600519", short_name: "" }),
    ]);
    expect(out).toHaveLength(2);
    expect(out.map((c) => c.nature)).toEqual(["real", "synthetic"]);
  });

  it("lists real companies before synthetic ones", () => {
    const out = byCompany([
      row({ nature: "synthetic", stock_code: "900001" }),
      row({ nature: "real", stock_code: "600309", short_name: "万华化学" }),
    ]);
    expect(out[0].nature).toBe("real");
  });

  it("keeps years sorted even when the server returns them out of order", () => {
    const out = byCompany([
      row({ stock_code: "900001", fiscal_year: 2024 }),
      row({ stock_code: "900001", fiscal_year: 2019 }),
      row({ stock_code: "900001", fiscal_year: 2021 }),
    ]);
    expect(out[0].years).toEqual([2019, 2021, 2024]);
  });

  it("does not duplicate a year the server listed twice", () => {
    const out = byCompany([
      row({ stock_code: "900001", fiscal_year: 2023 }),
      row({ stock_code: "900001", fiscal_year: 2023 }),
    ]);
    expect(out[0].years).toEqual([2023]);
  });
});
