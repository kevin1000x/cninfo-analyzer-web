import { afterEach, describe, expect, it, vi } from "vitest";
import { byCompany, getCoverage, verify, type CoverageRow } from "./auditApi";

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

describe("verify", () => {
  /*
   * These pin the wire contract, not the UI. What matters here is that the
   * client sends ONE string and nothing else: `D-010` draws the line at
   * "a pasted conclusion is a claim to be judged, a pasted set of accounts is
   * the user's own financial data". If a second content field ever appears in
   * this body, that line has moved.
   */
  function stubFetch(status: number, body: unknown) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    return calls;
  }

  afterEach(() => vi.unstubAllGlobals());

  const hash = "ef".repeat(32);
  const answer = {
    refused: false, refusal: null, value: "0.1798",
    evidence: { data_source: "annual-report:sample", execution_hash: hash },
  };
  const report = {
    text: "600519 2023 年资产负债率 17.98%",
    read_as: "STATEMENT" as const,
    claims: [{
      text: "600519 2023 年资产负债率 17.98%", verdict: "CONSISTENT",
      verdict_meaning: "数值一致", reason: "一致", inherited: null,
      answer,
    }],
    counts: {
      CONSISTENT: 1,
      INCONSISTENT: 0,
      AMBIGUOUS_BASIS: 0,
      NOT_COVERED: 0,
      NOT_CHECKABLE: 0,
    },
    answer: null,
  };

  it("posts exactly one field, named text", async () => {
    const calls = stubFetch(200, { report, page: "我把这段话读成：待核声明" });
    await verify("600519 2023 年资产负债率 17.98%");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/api/audit/verify");
    const sent = JSON.parse(String(calls[0].init.body)) as Record<
      string,
      unknown
    >;
    // Exactly one key. A file, a table or a rows[] would each be a new key.
    expect(Object.keys(sent)).toEqual(["text"]);
  });

  it("returns the server-rendered page verbatim", async () => {
    const page = "我把这段话读成：待核声明\n\n拆出 1 条，逐条判定：";
    stubFetch(200, { report, page });
    const got = await verify("x");
    // Verbatim: there is exactly one human-readable contract and it is
    // server-side. Any transformation here would be a second version.
    expect(got.page).toBe(page);
  });

  it("surfaces a 4xx as an AuditApiError carrying the server's detail", async () => {
    stubFetch(400, { detail: "text 要是一个非空字符串" });
    await expect(verify("")).rejects.toMatchObject({
      status: 400,
      message: "text 要是一个非空字符串",
    });
  });

  it("keeps all five verdict counts, including the zeros", async () => {
    stubFetch(200, { report, page: "报告" });
    const got = await verify("x");
    // A missing key and a zero are not the same thing to a reader.
    expect(Object.keys(got.report.counts).sort()).toEqual([
      "AMBIGUOUS_BASIS",
      "CONSISTENT",
      "INCONSISTENT",
      "NOT_CHECKABLE",
      "NOT_COVERED",
    ]);
  });

  it("keeps evidence verbatim by original claim index, and supports older servers", async () => {
    const snippet = `  证据 1 ${hash}\n`;
    const page = "报告\n" + snippet;
    stubFetch(200, { report, page, evidence: [snippet] });
    expect((await verify("x")).evidence).toEqual([snippet]);
    stubFetch(200, { report, page });
    expect((await verify("x")).evidence).toBeUndefined();
  });

  it.each([null, [null], [], ["串条"], ["证据", "多余"], [123]].map(evidence => ({ evidence })))(
    "falls back to the complete original when the evidence index is invalid (%#)",
    async ({ evidence }) => {
      stubFetch(200, { report, page: "证据", evidence });
      const result = await verify("x");
      expect(result.page).toBe("证据");
      expect(result.evidence).toBeUndefined();
    },
  );

  it.each([
    null, {}, { page: 123, report }, { page: "", report },
    { page: "报告", report: { ...report, read_as: "OTHER" } },
    { page: "报告", report: { ...report, counts: {} } },
    { page: "报告", report: { ...report, claims: [] } },
    { page: "报告", report: { ...report, text: " " } },
    { page: "报告", report: { ...report, claims: [{ ...report.claims[0], text: "  " }] } },
    { page: "报告", report: { ...report, claims: [{ ...report.claims[0], reason: " " }] } },
    { page: "报告", report: { ...report, claims: [{ ...report.claims[0], verdict: "OTHER" }] } },
    { page: "报告", report: { ...report, claims: [{ ...report.claims[0], reason: {} }] } },
    { page: "报告", report: { ...report, claims: [{ ...report.claims[0], answer: null }] } },
    { page: "报告", report: { ...report, counts: { ...report.counts, CONSISTENT: 2 } } },
  ])("does not trust incomplete verification response (%#)", async body => {
    stubFetch(200, body);
    await expect(verify("x")).rejects.toThrow("核查报告");
  });

  it("does not mistake a summary mention for the original evidence of that claim", async () => {
    const detail = `依据 ${hash}`;
    const page = "报告摘要\n" + detail;
    stubFetch(200, { report, page, evidence: ["报告摘要"] });
    expect((await verify("x")).evidence).toBeUndefined();
    stubFetch(200, { report, page, evidence: [detail] });
    expect((await verify("x")).evidence).toEqual([detail]);
  });

  function single(verdict: keyof typeof report.counts, value: unknown) {
    return {
      ...report,
      counts: { ...report.counts, CONSISTENT: 0, [verdict]: 1 },
      claims: [{ ...report.claims[0], verdict, answer: value }],
    };
  }

  const refused = { refused: true, value: null, refusal: { refused: true }, evidence: {} };

  it.each(["CONSISTENT", "INCONSISTENT", "AMBIGUOUS_BASIS"] as const)(
    "never shows %s for a refused answer",
    async verdict => {
      stubFetch(200, { report: single(verdict, refused), page: "拒答" });
      await expect(verify("x")).rejects.toMatchObject({ status: 502 });
      stubFetch(200, { report: single(verdict, answer), page: "报告" });
      await expect(verify("x")).resolves.toHaveProperty("page", "报告");
    },
  );

  it.each([
    { evidence: true }, { evidence: [] }, { evidence: {} },
    { evidence: { ...answer.evidence, data_source: "  " } },
    { evidence: { ...answer.evidence, execution_hash: null } },
    { evidence: { ...answer.evidence, execution_hash: "g".repeat(64) } },
    { evidence: { ...answer.evidence, execution_hash: hash.slice(1) } },
    { value: null }, { value: 0.1798 }, { value: "NaN" }, { value: "0.1798%" },
    { refusal: { refused: true } },
  ])("requires a computed value and its source and hash (%#)", async override => {
    const invalid = single("CONSISTENT", { ...answer, ...override });
    stubFetch(200, { report: invalid, page: "报告" });
    await expect(verify("x")).rejects.toMatchObject({ status: 502 });
  });

  it("keeps uncheckable and uncovered cases distinct from computed comparisons", async () => {
    for (const item of [refused, null, { ...answer, value: "-1.234E-27" }]) {
      stubFetch(200, { report: single("NOT_COVERED", item), page: "核不了" });
      await expect(verify("x")).resolves.toHaveProperty("page", "核不了");
    }
    stubFetch(200, { report: single("NOT_CHECKABLE", answer), page: "报告" });
    await expect(verify("x")).rejects.toMatchObject({ status: 502 });
  });

  it("accepts a refused question but rejects a computed result without provenance", async () => {
    const question = {
      ...report, read_as: "QUESTION", answer: refused, claims: [],
      counts: { ...report.counts, CONSISTENT: 0 },
    };
    stubFetch(200, { report: question, page: "不在范围内" });
    await expect(verify("x")).resolves.toHaveProperty("page", "不在范围内");
    stubFetch(200, { report: { ...question, answer: { ...answer, evidence: {} } }, page: "报告" });
    await expect(verify("x")).rejects.toMatchObject({ status: 502 });
  });

  const metric = { id: "return_on_total_assets", name: "总资产收益率", version: 2, aliases: ["ROA"] };
  const covered = { rows: [row({})], notice: "示例", counts: { total: 1, real: 0, synthetic: 1 } };

  it("keeps registered metrics separate from the data coverage counts", async () => {
    const body = { ...covered, metrics: [metric, { ...metric, id: "x", name: "甲", aliases: [] }] };
    const calls = stubFetch(200, body);
    await expect(getCoverage()).resolves.toEqual(body);
    expect(calls).toHaveLength(1);
  });

  it.each([
    null, "ROA", [], [null], [metric, metric], [{ ...metric, id: "   " }],
    [{ ...metric, name: "" }], [{ ...metric, version: 0 }],
    [{ ...metric, version: "2" }], [{ ...metric, aliases: "ROA" }],
    [{ ...metric, aliases: [null] }], [{ ...metric, aliases: [" "] }],
  ].map(metrics => ({ metrics })))("ignores a malformed optional catalog without hiding coverage (%#)", async ({ metrics }) => {
    stubFetch(200, { ...covered, metrics });
    await expect(getCoverage()).resolves.toEqual(covered);
  });

  it("requires a recognised source and notice before showing coverage", async () => {
    stubFetch(200, { rows: [row({ nature: "real" })] });
    await expect(getCoverage()).rejects.toThrow("覆盖清单");
    stubFetch(200, { notice: "示例", rows: [{ ...row({}), nature: "unknown" }] });
    await expect(getCoverage()).rejects.toThrow("覆盖清单");
    const coverage = { rows: [row({})], notice: "示例", counts: { total: 1, real: 0, synthetic: 1 } };
    stubFetch(200, coverage);
    await expect(getCoverage()).resolves.toEqual(coverage);
  });
});

describe("audit request deadline", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // Simulate fetch's native signal handling both before and after headers arrive.
  function stall(stage: "headers" | "body") {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", async (_url: string, { signal }: RequestInit) => {
      if (!signal) throw new Error("missing cancellation signal");
      if (stage === "headers") {
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      return new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
        },
      }));
    });
  }

  it.each(["headers", "body"] as const)("stops stalled %s without aborting the form", async stage => {
    stall(stage);
    const form = new AbortController();
    const expected = [getCoverage(form.signal), verify("测试", form.signal)].map(request =>
      expect(request).rejects.toMatchObject({ status: 504, message: expect.stringContaining("超时") }),
    );
    await vi.advanceTimersByTimeAsync(30_000);
    await Promise.all(expected);
    expect(form.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves intentional cancellation and clears its timer", async () => {
    stall("body");
    const form = new AbortController();
    const pending = verify("测试", form.signal);
    await vi.advanceTimersByTimeAsync(1);
    form.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
