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
  const question = "600519 2023 年资产负债率 17.98%";
  // Calculated independently with Python SHA-256 over " ".join(question.split()).
  const questionHash = "e0448cd5d6df5faffb248abf1a424c9b0b85867a05abf633e10715dd3b806a95";
  function proof(asked = question, digest = questionHash, execution = hash) {
    return [
      "问的是什么", "    " + asked, "", "  这次执行",
      "      这次提问的指纹", "      ↳ " + digest,
      "      这次执行的指纹", "      ↳ " + execution,
      "      指标名怎么定下来的", "      ↳ alias_table",
    ].join("\n");
  }
  function indexed(...evidence: string[]) {
    const rule = "=".repeat(68);
    return "报告\n" + evidence.map((snippet, i) =>
      `\n${rule}\n第 ${i + 1} 条的证据链\n${rule}\n${snippet}\n`).join("");
  }
  const answer = {
    question, question_sha256: questionHash,
    refused: false, refusal: null, value: "0.1798",
    evidence: { data_source: "annual-report:sample", execution_hash: hash },
  };
  const report = {
    text: question,
    read_as: "STATEMENT" as const,
    claims: [{
      text: question, verdict: "CONSISTENT",
      verdict_meaning: "数值一致", reason: "一致", inherited: null,
      asked: question, answer,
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

  describe("optional verification progress", () => {
    const streamed = { report, page: indexed(proof()), evidence: [proof()] };
    const final = JSON.stringify(streamed);
    const first = JSON.stringify({ progress: "正在核查。🧾" });
    const second = JSON.stringify({ progress: "正在生成报告。" });
    const encoder = new TextEncoder();
    const headers = { "Content-Type": "Application/X-NDJSON; charset=utf-8" };

    function respond(body: BodyInit | null, status = 200) {
      const fetch = vi.fn(async () => new Response(body, { headers, status }));
      vi.stubGlobal("fetch", fetch);
      return fetch;
    }

    it("requests progress only with a listener and accepts one legacy response without resubmission", async () => {
      const calls = stubFetch(200, streamed);
      const progress = vi.fn();
      await expect(verify(question, undefined, progress)).resolves.toEqual(streamed);
      expect(progress).not.toHaveBeenCalled();
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe("/api/audit/verify");
      expect(new Headers(calls[0].init.headers).get("Accept")).toBe("application/x-ndjson");
      expect(JSON.parse(String(calls[0].init.body))).toEqual({ text: question });
      await expect(verify(question)).resolves.toEqual(streamed);
      expect(new Headers(calls[1].init.headers).get("Accept")).toBeNull();
    });

    it("rejects an unsolicited stream even when the first record looks like a JSON body", async () => {
      respond(final);
      await expect(verify(question)).rejects.toMatchObject({ status: 502 });
    });

    it("delivers a complete progress line before receiving the result, even across UTF-8 boundaries", async () => {
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      const fetch = respond(new ReadableStream<Uint8Array>({ start(c) { stream = c; } }));
      const progress = vi.fn();
      const request = verify(question, undefined, progress);
      for (const byte of encoder.encode(first + "\r\n")) stream.enqueue(Uint8Array.of(byte));
      try {
        await vi.waitFor(() => expect(progress).toHaveBeenCalledWith("正在核查。🧾"));
      } finally {
        stream.enqueue(encoder.encode(second + "\n" + final.slice(0, 11)));
        stream.enqueue(encoder.encode(final.slice(11) + "\n"));
        stream.close();
        await expect(request).resolves.toEqual(streamed);
      }
      expect(progress.mock.calls).toEqual([["正在核查。🧾"], ["正在生成报告。"]]);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([201, 206])("cancels HTTP %i without accepting a complete-looking result", async status => {
      const cancel = vi.fn();
      const fetch = respond(new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(encoder.encode(final + "\n"));
          c.close();
        },
        cancel,
      }), status);
      const progress = vi.fn();
      await expect(verify(question, undefined, progress)).rejects.toMatchObject({ status: 502 });
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(progress).not.toHaveBeenCalled();
    });

    it.each([true, false])("rejects partial JSON even with a complete report (progress requested: %s)", async requested => {
      const calls = stubFetch(206, streamed);
      await expect(verify(question, undefined, requested ? vi.fn() : undefined)).rejects.toMatchObject({ status: 502 });
      expect(calls).toHaveLength(1);
    });

    it("preserves HTTP errors even if a proxy labels them as streams", async () => {
      const fetch = respond(JSON.stringify({ detail: "输入过长" }), 400);
      const progress = vi.fn();
      await expect(verify(question, undefined, progress)).rejects.toMatchObject({ status: 400, message: "输入过长" });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(progress).not.toHaveBeenCalled();
    });

    it("accepts 32 progress messages of exactly 512 UTF-8 bytes each", async () => {
      const message = "🧾".repeat(128);
      respond((JSON.stringify({ progress: message }) + "\n").repeat(32) + final + "\n");
      const progress = vi.fn();
      await expect(verify(question, undefined, progress)).resolves.toEqual(streamed);
      expect(progress).toHaveBeenCalledTimes(32);
      expect(progress).toHaveBeenLastCalledWith(message);
    });

    it.each([
      [(first + "\n").repeat(33), 32],
      [JSON.stringify({ progress: "核".repeat(171) }) + "\n", 0],
    ] as const)("rejects excess progress before delivering it or the report (%#)", async (lines, count) => {
      const fetch = respond(lines + final + "\n");
      const progress = vi.fn();
      await expect(verify(question, undefined, progress)).rejects.toMatchObject({ status: 502 });
      expect(progress).toHaveBeenCalledTimes(count);
      expect(fetch).toHaveBeenCalledOnce();
    });

    // Exercise bytes after decompression, including non-ASCII progress and
    // report fields. A compressed Content-Length cannot bound the body.
    const limit = 16 * 1024 * 1024;
    function paddedResponse(stream: boolean, size: number) {
      const head = encoder.encode(stream ? first + "\n" : "");
      const tail = encoder.encode(final + (stream ? "\n" : ""));
      const padding = new Uint8Array(1024 * 1024).fill(32);
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(head);
          for (let n = size - head.length - tail.length; n > 0; n -= padding.length) {
            c.enqueue(padding.subarray(0, n));
          }
          c.enqueue(tail);
          c.close();
        },
      });
      const fetch = vi.fn(async () => new Response(body, { headers: {
        "Content-Type": stream ? "application/x-ndjson" : "application/json",
        "Content-Length": "256",
      } }));
      vi.stubGlobal("fetch", fetch);
      return fetch;
    }

    it.each([true, false])("accepts exactly 16 MiB including the final record (stream: %s)", async stream => {
      paddedResponse(stream, limit);
      await expect(verify(question, undefined, vi.fn())).resolves.toEqual(streamed);
    });

    it.each([true, false])("rejects even one byte over 16 MiB (stream: %s)", async stream => {
      const fetch = paddedResponse(stream, limit + 1);
      await expect(verify(question, undefined, vi.fn())).rejects.toMatchObject({ status: 502 });
      expect(fetch).toHaveBeenCalledOnce();
    });

    it.each([200, 400])("cancels an oversized record before an LF or EOF (HTTP %i)", async status => {
      const cancel = vi.fn();
      const chunk = new Uint8Array(1024 * 1024).fill(97);
      respond(new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < 20; i++) c.enqueue(chunk);
          c.close();
        },
        cancel,
      }), status);
      await expect(verify(question, undefined, vi.fn())).rejects.toMatchObject({ status: 502 });
      expect(cancel).toHaveBeenCalledOnce();
    });

    it.each([
      null, "", first + "\n", first + "\n{", first + "\n" + final,
      first + "\n" + final + "\n" + final + "\n", first + "\n" + final + "\n" + second + "\n",
      "{\"progress\":0}\n" + final + "\n", "{\"progress\":\" \"}\n" + final + "\n",
      JSON.stringify({ ...streamed, progress: "错误" }) + "\n",
      first + "\n" + JSON.stringify({ page: "空报告" }) + "\n",
      first + "\n" + JSON.stringify({ report: { ...report, text: "另一段" }, page: "旧报告" }) + "\n",
      // Without fatal UTF-8 decoding a corrupt progress record would still be displayed.
      Uint8Array.from([...encoder.encode('{"progress":"'), 0xff, ...encoder.encode('"}\n' + final + "\n")]),
    ])("fails closed on broken frames and missing or conflicting results (%#)", async body => {
      const fetch = respond(body);
      const progress = vi.fn();
      await expect(verify(question, undefined, progress)).rejects.toMatchObject({ status: 502 });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(progress.mock.calls.every(([message]) => message === "正在核查。🧾")).toBe(true);
    });

    it("applies the same evidence alignment checks as a legacy response", async () => {
      respond(first + "\n" + JSON.stringify({ ...streamed, evidence: ["串条"] }) + "\n");
      const data = await verify(question, undefined, vi.fn());
      expect(data.page).toBe(streamed.page);
      expect(data.evidence).toBeUndefined();
    });

    it("does not publish buffered progress or a result after the user cancels", async () => {
      const form = new AbortController();
      const progress = vi.fn(() => form.abort());
      respond([first, second, final, ""].join("\n"));
      await expect(verify(question, form.signal, progress)).rejects.toMatchObject({ name: "AbortError" });
      expect(progress).toHaveBeenCalledTimes(1);
    });
  });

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
    const got = await verify(report.text);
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
    const got = await verify(report.text);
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
    const snippet = proof();
    const page = indexed(snippet);
    stubFetch(200, { report, page, evidence: [snippet] });
    expect((await verify(report.text)).evidence).toEqual([snippet]);
    stubFetch(200, { report, page });
    expect((await verify(report.text)).evidence).toBeUndefined();
  });

  it("rejects a response for another paste, including from an older service", async () => {
    stubFetch(200, { report, page: "报告" });
    await expect(verify("600519 2023 年资产负债率 60%")).rejects.toMatchObject({ status: 502 });
    // The pre-index service flattened line breaks. The new service keeps
    // them, since a line break can reset the scope or split claims.
    const wrapped = question.replace(" ", "\n");
    await expect(verify(wrapped)).resolves.toHaveProperty("page", "报告");
    stubFetch(200, { report, page: proof(), evidence: [proof()] });
    await expect(verify(wrapped)).rejects.toMatchObject({ status: 502 });
  });

  it("does not send BOM-only lines to older services or reduce the byte count", async () => {
    const raw = "\uFEFF\n" + report.text;
    const calls = stubFetch(200, { report, page: "报告" });
    await verify(raw);
    const sent = JSON.parse(String(calls[0].init.body)).text;
    expect(sent).not.toContain("\uFEFF");
    expect(sent.trim()).toBe(report.text);
    expect(new TextEncoder().encode(sent)).toHaveLength(new TextEncoder().encode(raw).length);
  });

  it("allows Python line boundaries and whitespace around pasted text", async () => {
    const raw = "\uFEFF\t 600519\u3000 \r\n 2023 年资产负债率\x1f17.98% ";
    const text = "600519\n2023 年资产负债率 17.98%";
    stubFetch(200, { report: { ...report, text }, page: "报告" });
    for (const separator of ["\r\n", "\x1c", "\x85", "\u2028", "\u2029"]) {
      await expect(verify(raw.replace("\r\n", separator))).resolves.toHaveProperty("report.text", text);
    }
  });

  it("checks each question independently even when two claims use the same calculation", async () => {
    const other = question.replace("17.98%", "60%");
    const otherHash = "de1063b1c680e68fe0e37ab68fe0d58b4302036d107c94dc446d2373c43346b8";
    const second = {
      ...report.claims[0], text: other, asked: other, verdict: "INCONSISTENT",
      answer: { ...answer, question: other, question_sha256: otherHash },
    };
    const pair = {
      ...report, claims: [...report.claims, second], text: question + "，" + other,
      counts: { ...report.counts, INCONSISTENT: 1 },
    };
    const evidence = [proof(), proof(other, otherHash)];
    const page = indexed(...evidence);
    stubFetch(200, { report: pair, page, evidence });
    expect((await verify(pair.text)).evidence).toEqual(evidence);
    for (const response of [
      { report: { ...pair, claims: pair.claims.toReversed() }, page, evidence },
      { report: pair, page, evidence: [hash, hash] },
      { report: pair, page: evidence.toReversed().join("\n\n"), evidence },
    ]) {
      stubFetch(200, response);
      const result = await verify(pair.text);
      expect(result.evidence).toBeUndefined();
      expect(result.page).toBe(response.page);
    }
  });

  it.each([
    proof(question, questionHash + "a"), proof(question, questionHash, "0" + hash),
    proof(question, hash, questionHash), proof(question, "extra", hash) + "\n" + questionHash,
  ])("requires complete digests in the right positions (%#)", async snippet => {
    stubFetch(200, { report, page: indexed(snippet), evidence: [snippet] });
    expect((await verify(question)).evidence).toBeUndefined();
  });

  it("does not attach a proof from another question or a spurious inherited context", async () => {
    const first = report.claims[0];
    const detail = proof();
    for (const claim of [
      { ...first, asked: "其他问题" },
      { ...first, text: "其他声明" },
      { ...first, answer: { ...answer, question: "不同的提问" } },
      { ...first, answer: { ...answer, question_sha256: undefined } },
    ]) {
      stubFetch(200, { report: { ...report, claims: [claim] }, page: indexed(detail), evidence: [detail] });
      expect((await verify(question)).evidence).toBeUndefined();
    }
  });

  it("honours inherited and wrapped text and a refusal's original evidence", async () => {
    const text = "毛利率（\n未限定）12%";
    const asked = "600519 2023年 " + text;
    const digest = "d51adb5c180f561b7af6f1de28432a935384fb534e8e88ee4a20215005e23151";
    const detail = proof(asked.replace("\n", " "), digest);
    const body = single("NOT_COVERED", {
      ...refused, question: asked.replace("\n", " "), question_sha256: digest,
      evidence: { execution_hash: hash },
    });
    const claim = { ...body.claims[0], asked, inherited: "主体与期间", text };
    const paste = question + "，" + text;
    const pair = {
      ...body, text: paste, claims: [report.claims[0], claim],
      counts: { ...body.counts, CONSISTENT: 1 },
    };
    const evidence = [proof(), detail];
    stubFetch(200, { report: pair, page: indexed(...evidence), evidence });
    expect((await verify(paste)).evidence).toEqual(evidence);
  });

  it.each([null, [null], [], ["串条"], ["证据", "多余"], [123]].map(evidence => ({ evidence })))(
    "falls back to the complete original when the evidence index is invalid (%#)",
    async ({ evidence }) => {
      stubFetch(200, { report, page: "证据", evidence });
      const result = await verify(report.text);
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
    await expect(verify(report.text)).rejects.toThrow("核查报告");
  });

  it("does not mistake a summary mention for the original evidence of that claim", async () => {
    const detail = proof();
    const page = "报告摘要\n" + indexed(detail);
    stubFetch(200, { report, page, evidence: ["报告摘要"] });
    expect((await verify(report.text)).evidence).toBeUndefined();
    stubFetch(200, { report, page, evidence: [detail] });
    expect((await verify(report.text)).evidence).toEqual([detail]);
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
      await expect(verify(report.text)).rejects.toMatchObject({ status: 502 });
      stubFetch(200, { report: single(verdict, answer), page: "报告" });
      await expect(verify(report.text)).resolves.toHaveProperty("page", "报告");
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
    await expect(verify(report.text)).rejects.toMatchObject({ status: 502 });
  });

  it("keeps uncheckable and uncovered cases distinct from computed comparisons", async () => {
    for (const item of [refused, null, { ...answer, value: "-1.234E-27" }]) {
      stubFetch(200, { report: single("NOT_COVERED", item), page: "核不了" });
      await expect(verify(report.text)).resolves.toHaveProperty("page", "核不了");
    }
    stubFetch(200, { report: single("NOT_CHECKABLE", answer), page: "报告" });
    await expect(verify(report.text)).rejects.toMatchObject({ status: 502 });
  });

  it("keeps copied evidence complete and under its own numbered heading", async () => {
    const evidence = [proof()];
    const page = indexed(...evidence);
    for (const response of [
      { page, evidence: [proof().slice(0, proof().indexOf("      指标名"))] },
      { page: page.replace("第 1 条", "第 2 条"), evidence },
      { page: page.replace("第 1 条", "第 2 条") + proof(), evidence },
    ]) {
      stubFetch(200, { report, ...response });
      const result = await verify(report.text);
      expect(result.page).toBe(response.page);
      expect(result.evidence).toBeUndefined();
    }
  });

  it("checks the actual question and both fingerprints on single answers", async () => {
    const single = {
      ...report, read_as: "QUESTION", answer, claims: [],
      counts: { ...report.counts, CONSISTENT: 0 },
    };
    const page = "报告\n" + proof();
    stubFetch(200, { report: single, evidence: [], page });
    await expect(verify(question)).resolves.toHaveProperty("page", page);
    for (const response of [
      { report: { ...single, answer: { ...answer, question: "另一个问题" } }, page },
      { report: single, page: proof(question, hash) },
      { report: single, page: proof(question, questionHash, questionHash) },
    ]) {
      stubFetch(200, response);
      await expect(verify(question)).rejects.toMatchObject({ status: 502 });
    }
  });

  it("accepts a refused question but rejects a computed result without provenance", async () => {
    const questionReport = {
      ...report, read_as: "QUESTION", answer: { ...answer, ...refused, evidence: { execution_hash: hash } }, claims: [],
      counts: { ...report.counts, CONSISTENT: 0 },
    };
    stubFetch(200, { report: questionReport, page: proof() });
    await expect(verify(report.text)).resolves.toHaveProperty("page", proof());
    stubFetch(200, { report: { ...questionReport, answer: { ...answer, evidence: {} } }, page: "报告" });
    await expect(verify(report.text)).rejects.toMatchObject({ status: 502 });
  });

  describe("local question digest", () => {
    const oneQuestion = {
      ...report, read_as: "QUESTION", answer, claims: [],
      counts: { ...report.counts, CONSISTENT: 0 },
    };
    const withEvidence = { report, page: indexed(proof()), evidence: [proof()] };

    it("rejects a stale hash even when the answer and appendix agree", async () => {
      const staleHash = "de1063b1c680e68fe0e37ab68fe0d58b4302036d107c94dc446d2373c43346b8";
      const stale = { ...answer, question_sha256: staleHash };
      const snippet = proof(question, staleHash);
      stubFetch(200, { report: { ...oneQuestion, answer: stale }, page: snippet });
      await expect(verify(question)).rejects.toMatchObject({
        status: 502, message: expect.stringContaining("指纹与题面不符"),
      });

      const claims = [{ ...report.claims[0], answer: stale }];
      const page = indexed(snippet);
      stubFetch(200, { report: { ...report, claims }, page, evidence: [snippet] });
      const result = await verify(question);
      expect(result.evidence).toBeUndefined();
      expect(result.page).toBe(page);
      expect(result.report.claims).toEqual(claims);
    });

    it.each([true, false])("matches Python whitespace in a wrapped question (refused %s)", async denied => {
      const text = "600519 2023\n年\n毛利率 🧾";
      const raw = "600519\t\u001f2023\u001c年\u0085毛利率\u3000🧾";
      const digest = "b6538bc1cb77becee4805bb12f3de6a4db8d91fa4b7db45547fe6bee7aedc612";
      const asked = denied ? text : text.replaceAll("\n", " ");
      const response = { ...answer, ...(denied ? refused : {}),
        evidence: answer.evidence, question: asked, question_sha256: digest };
      const page = proof(asked, digest);
      stubFetch(200, { report: { ...oneQuestion, text, answer: response }, page });
      await expect(verify(raw)).resolves.toHaveProperty("page", page);
    });

    it("keeps significant zero-width spaces", async () => {
      const text = "600519 2023年 毛利率\u200b🧾";
      const digest = "d004819705503d56a00990b33f6265b21c5658e2063530066a09f9696833e2bc";
      const page = proof(text, digest);
      const response = { ...answer, question: text, question_sha256: digest };
      stubFetch(200, { report: { ...oneQuestion, text, answer: response }, page });
      await expect(verify(text)).resolves.toHaveProperty("page", page);
    });

    it("does not hash a replacement character for an unpaired surrogate", async () => {
      const text = "甲\ud800";
      const digest = "8d618f7b93964f228b425a4856dadd55374513c7b626108e5c68b4aac682cb49";
      const response = { ...answer, question: text, question_sha256: digest };
      stubFetch(200, { report: { ...oneQuestion, text, answer: response }, page: proof(text, digest) });
      await expect(verify(text)).rejects.toMatchObject({ status: 502 });
    });

    it.each(["missing", "error"])("handles unavailable Web Crypto (%s) without exposing unverified evidence", async kind => {
      const digest = vi.fn().mockRejectedValue(new Error("internal failure"));
      vi.stubGlobal("crypto", kind === "missing" ? undefined : { subtle: { digest } });
      stubFetch(200, { report: oneQuestion, page: proof() });
      await expect(verify(question)).rejects.toMatchObject({ message: expect.stringContaining("指纹") });
      stubFetch(200, withEvidence);
      const result = await verify(question);
      expect(result.evidence).toBeUndefined();
      expect(result.page).toBe(withEvidence.page);
      stubFetch(200, { report, page: "旧版原文" });
      await expect(verify(question)).resolves.toHaveProperty("page", "旧版原文");
    });

    it("limits work to the server's 24 answered claims", async () => {
      const digest = vi.fn(crypto.subtle.digest.bind(crypto.subtle));
      vi.stubGlobal("crypto", { subtle: { digest } });
      for (const count of [24, 25]) {
        const claims = Array.from({ length: count }, () => report.claims[0]);
        const evidence = claims.map(() => proof());
        const text = claims.map(c => c.text).join("，");
        const page = indexed(...evidence);
        const counts = { ...report.counts, CONSISTENT: count };
        stubFetch(200, { report: { ...report, claims, text, counts }, page, evidence });
        digest.mockClear();
        const result = await verify(text);
        expect(result.page).toBe(page);
        expect(result.evidence).toEqual(count === 24 ? evidence : undefined);
        expect(digest.mock.calls.length).toBeLessThanOrEqual(24);
      }
    });

    it("rejects an oversized inherited question before dispatching crypto", async () => {
      const digest = vi.fn();
      vi.stubGlobal("crypto", { subtle: { digest } });
      const asked = "甲".repeat(12000) + question;
      const claims = [{ ...report.claims[0], asked, inherited: "前文", answer: { ...answer, question: asked } }];
      const detail = proof(asked);
      stubFetch(200, { report: { ...report, claims }, page: indexed(detail), evidence: [detail] });
      expect((await verify(question)).evidence).toBeUndefined();
      expect(digest).not.toHaveBeenCalled();
    });

    it("includes digest checks in the existing deadline", async () => {
      vi.useFakeTimers();
      try {
        const digest = vi.fn(() => new Promise(() => {}));
        vi.stubGlobal("crypto", { subtle: { digest } });
        const form = new AbortController();
        stubFetch(200, { report: oneQuestion, page: proof() });
        const result = expect(verify(question, form.signal)).rejects.toMatchObject({ status: 504 });
        await vi.advanceTimersByTimeAsync(29_999);
        expect(digest).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(1);
        await result;
        expect(form.signal.aborted).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it("never returns a report if its request was cancelled during digest completion", async () => {
      const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(question));
      // Sweep the microtasks between digest resolution and the response
      // being delivered. Once the request has finished its signal detaches.
      for (let delay = 0; delay <= 12; delay++) {
        const form = new AbortController();
        const calls = stubFetch(200, withEvidence);
        const digest = async () => {
          let ticks = delay;
          const cancel = () => ticks-- ? queueMicrotask(cancel) : form.abort();
          queueMicrotask(cancel);
          return bytes;
        };
        vi.stubGlobal("crypto", { subtle: { digest } });
        const state = await verify(question, form.signal).then(() => "done", error => error.name);
        expect(state).toBe(calls[0].init.signal?.aborted ? "AbortError" : "done");
      }
    });

    it.each(["QUESTION", "STATEMENT"])("cancels a pending digest on %s", async kind => {
      const digest = vi.fn(() => new Promise(() => {}));
      vi.stubGlobal("crypto", { subtle: { digest } });
      const form = new AbortController();
      stubFetch(200, kind === "QUESTION" ? { report: oneQuestion, page: proof() } : withEvidence);
      const pending = verify(question, form.signal);
      await vi.waitFor(() => expect(digest).toHaveBeenCalled(), { timeout: 400 });
      form.abort();
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    });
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

  it("includes a stalled progress stream in the existing 30-second deadline", async () => {
    vi.useFakeTimers();
    const form = new AbortController();
    const cancelled = vi.fn();
    const progress = vi.fn();
    vi.stubGlobal("fetch", async () => new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('{"progress":"正在核查。"}\n'));
      },
      cancel: cancelled,
    }), { headers: { "Content-Type": "application/x-ndjson" } }));
    const pending = verify("测试", form.signal, progress);
    const result = expect(pending).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(progress).toHaveBeenCalledWith("正在核查。");
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(cancelled).toHaveBeenCalledOnce();
    expect(form.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["timeout", "user"] as const)("cancels a stalled JSON fallback (%s)", async cause => {
    vi.useFakeTimers();
    const form = new AbortController();
    const cancelled = vi.fn();
    vi.stubGlobal("fetch", async () => new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('{"report":')); },
      cancel: cancelled,
    }), { headers: { "Content-Type": "application/json" } }));
    const pending = verify("测试", form.signal, vi.fn());
    const result = expect(pending).rejects.toMatchObject(
      cause === "timeout" ? { status: 504 } : { name: "AbortError" },
    );
    await vi.advanceTimersByTimeAsync(29_999);
    expect(cancelled).not.toHaveBeenCalled();
    if (cause === "user") form.abort();
    else await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(cancelled).toHaveBeenCalledOnce();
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
